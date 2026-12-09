import * as THREE from "three";
import { GLTFLoader } from "./vendor/GLTFLoader.js";
import { TransformControls } from "./vendor/TransformControls.js";
import { buildPrompt, parseSceneCode } from "./ai.js";
import { MeshoptDecoder } from "./vendor/meshopt_decoder.module.js";
import {
  ArrayBufferTarget as Mp4Target,
  Muxer as Mp4Muxer,
} from "./vendor/mp4-muxer.mjs";
import {
  ArrayBufferTarget as WebmTarget,
  Muxer as WebmMuxer,
} from "./vendor/webm-muxer.mjs";
import { LineMaterial } from "./vendor/LineMaterial.js";
import { LineSegments2 } from "./vendor/LineSegments2.js";
import { LineSegmentsGeometry } from "./vendor/LineSegmentsGeometry.js";
import {
  fetchRepoModels,
  hasReadPermission,
  kvClearPrefix,
  kvGet,
  kvSet,
  scanFiles,
  scanFolder,
} from "./sources.js";

const WIDTH = 1080;
const HEIGHT = 1920;
const STAGGER = 0.7;
const ITEM_DURATION = 0.9;
const HOLD = 1.2;
const DROP_HEIGHT = 1.6;
const SOFT_DROP_HEIGHT = 1.2;
const SPIN_START = 0.2;
const SPIN_TURN = Math.PI / 2;
const MAX_PHOTO = 1600;
const FPS = 30;
const BITRATE = 8000000;

const ANIMATIONS = [
  ["drop", "Caída con rebote"],
  ["soft", "Caída suave"],
  ["grow", "Crecer desde cero"],
  ["spin", "Crecer girando"],
  ["wall", "Entrar desde la pared"],
  ["sweep", "Barrido de luz"],
];

const EFFECTS = [
  ["dust", "Polvo en la luz"],
  ["punch", "Golpe de zoom"],
];

const DUST_COUNT = 160;
const PUNCH_ZOOM = 0.08;

const MOTIONS = [
  ["none", "Estático"],
  ["dolly-in", "Avance suave"],
  ["dolly-out", "Retroceso suave"],
  ["slide-right", "Deslizar a la derecha"],
  ["slide-left", "Deslizar a la izquierda"],
];

const DOLLY = 0.8;
const SLIDE = 0.3;
const SLIDE_ZOOM = 1.06;
const ROOM_FRONT = 6.5;

const MODES = [
  ["translate", "Mover", "arrows-out-cardinal"],
  ["rotate", "Girar", "arrows-clockwise"],
  ["scale", "Escalar", "arrows-out-simple"],
];

const PANEL_BUTTONS = {
  "panel-catalog": "btn-add",
  "panel-animation": "btn-animation",
  "panel-camera": "btn-camera",
  "panel-project": "btn-project",
};

const $ = (id) => document.getElementById(id);
const canvas = $("canvas");
const toastEl = $("toast");
const emptyHint = $("empty-hint");
const panels = [...document.querySelectorAll(".panel")];

const items = [];
const modelCache = new Map();
let categories = [];
let category = "all";
let selected = null;
let modeIndex = 0;
let animType = "drop";
let motionType = "dolly-in";
const effects = { dust: false, punch: false };
let anim = null;
let recorder = null;
let recordedChunks = [];
let photoData = null;
let toastTimer = 0;
let suppressClick = false;

// SCENE
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setSize(WIDTH, HEIGHT, false);
renderer.shadowMap.enabled = true;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(55, WIDTH / HEIGHT, 0.1, 100);

const hemi = new THREE.HemisphereLight(0xfff4e2, 0x9c8a78, 1.6);
scene.add(hemi);

const sun = new THREE.DirectionalLight(0xffe4bf, 2.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6 });
scene.add(sun);

// Invisible floor that only shows the shadows of the furniture
const floor = new THREE.Mesh(
  new THREE.PlaneGeometry(40, 40),
  new THREE.ShadowMaterial({ opacity: 0.3 }),
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

const grid = new THREE.GridHelper(10, 20, 0xf0a85a, 0xf0a85a);
grid.material.transparent = true;
grid.material.opacity = 0.5;
scene.add(grid);

// ROOM
const roomMaterial = new THREE.ShaderMaterial({
  uniforms: {
    uMap: { value: null },
    uProj: { value: new THREE.Matrix4() },
    uRepeat: { value: new THREE.Vector2(1, 1) },
    uOffset: { value: new THREE.Vector2(0, 0) },
  },
  side: THREE.BackSide,
  vertexShader: `
    varying vec3 vWorld;
    void main() {
      vec4 world = modelMatrix * vec4(position, 1.0);
      vWorld = world.xyz;
      gl_Position = projectionMatrix * viewMatrix * world;
    }`,
  fragmentShader: `
    uniform sampler2D uMap;
    uniform mat4 uProj;
    uniform vec2 uRepeat;
    uniform vec2 uOffset;
    varying vec3 vWorld;
    void main() {
      vec4 clip = uProj * vec4(vWorld, 1.0);
      vec2 ndc = clip.xy / max(clip.w, 0.01);
      gl_FragColor = texture2D(uMap, uOffset + uRepeat * (ndc * 0.5 + 0.5));
      #include <colorspace_fragment>
    }`,
});

const room = new THREE.Group();
room.visible = false;
room.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), roomMaterial));
const roomEdges = new LineSegments2(
  new LineSegmentsGeometry().fromEdgesGeometry(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
  ),
  new LineMaterial({
    color: 0xf0a85a,
    linewidth: 10,
    depthTest: false,
    resolution: new THREE.Vector2(WIDTH, HEIGHT),
  }),
);
roomEdges.visible = false;
room.add(roomEdges);
const roomPivot = new THREE.Group();
roomPivot.position.set(0, 0, 5);
roomPivot.add(room);
scene.add(roomPivot);

// The photo is projected from this copy of the calibrated camera
const restCamera = new THREE.PerspectiveCamera(55, WIDTH / HEIGHT, 0.1, 100);
let photoTexture = null;

const transform = new TransformControls(camera, canvas);
scene.add(transform.getHelper());
transform.addEventListener("dragging-changed", (event) => {
  if (event.value) return;
  suppressClick = true;
  setTimeout(() => (suppressClick = false), 0);
});

// The center handle that scales every axis at once is removed
["gizmo", "picker"].forEach((key) => {
  const group = transform._gizmo[key].scale;
  [...group.children]
    .filter((child) => child.name === "XYZ")
    .forEach((child) => group.remove(child));
});

// Scaling is always proportional, so a handle never deforms the furniture
let scaleStart = null;
transform.addEventListener("mouseDown", (event) => {
  scaleStart = event.mode === "scale" ? transform.object.scale.clone() : null;
});
transform.addEventListener("objectChange", () => {
  if (!scaleStart || transform.mode !== "scale") return;
  const object = transform.object;
  const ratios = ["x", "y", "z"].map(
    (axis) => object.scale[axis] / scaleStart[axis],
  );
  const ratio = ratios.reduce(
    (best, value) => (Math.abs(value - 1) > Math.abs(best - 1) ? value : best),
    1,
  );
  const base = scaleStart.x;
  const factor = THREE.MathUtils.clamp(ratio, 0.05 / base, 20 / base);
  object.scale.copy(scaleStart).multiplyScalar(factor);
});

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

// UI HELPERS
function showToast(message, duration = 2600) {
  toastEl.textContent = message;
  toastEl.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => toastEl.classList.remove("is-visible"),
    duration,
  );
}

function updateGuides() {
  grid.visible = !anim;
  roomEdges.visible = !anim && $("panel-camera").classList.contains("is-open");
}

function closePanels() {
  panels.forEach((panel) => panel.classList.remove("is-open"));
  Object.values(PANEL_BUTTONS).forEach((id) =>
    $(id).classList.remove("is-active"),
  );
  updateGuides();
}

function togglePanel(id) {
  const opening = !$(id).classList.contains("is-open");
  closePanels();
  if (!opening) return;
  $(id).classList.add("is-open");
  $(PANEL_BUTTONS[id]).classList.add("is-active");
  updateGuides();
}

Object.entries(PANEL_BUTTONS).forEach(([panelId, buttonId]) => {
  $(buttonId).addEventListener("click", () => togglePanel(panelId));
});

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const num = (value, fallback) =>
  Number.isFinite(Number(value)) ? Number(value) : fallback;

// Both icon variants are swapped so the active button can show the dark one
function setIcon(buttonId, name) {
  const button = $(buttonId);
  button.querySelector(".icon-light").src = `./assets/icons/${name}.svg`;
  button.querySelector(".icon-dark").src = `./assets/icons/${name}-dark.svg`;
}

// CAMERA
const camFov = $("cam-fov");
const camHeight = $("cam-height");
const camTilt = $("cam-tilt");

function updateCamera() {
  camera.fov = Number(camFov.value);
  camera.position.set(0, Number(camHeight.value), 5);
  camera.rotation.order = "YXZ";
  camera.rotation.set(THREE.MathUtils.degToRad(Number(camTilt.value)), 0, 0);
  camera.updateProjectionMatrix();

  restCamera.fov = camera.fov;
  restCamera.position.copy(camera.position);
  restCamera.rotation.copy(camera.rotation);
  restCamera.updateProjectionMatrix();
  restCamera.updateMatrixWorld(true);
  roomMaterial.uniforms.uProj.value.multiplyMatrices(
    restCamera.projectionMatrix,
    restCamera.matrixWorldInverse,
  );
}

[camFov, camHeight, camTilt].forEach((input) =>
  input.addEventListener("input", updateCamera),
);
updateCamera();

// ROOM SIZE
const roomWidth = $("room-width");
const roomDepth = $("room-depth");
const roomHeight = $("room-height");
const roomShift = $("room-shift");
const roomYaw = $("room-yaw");

function updateRoom() {
  const width = Number(roomWidth.value);
  const depth = Number(roomDepth.value);
  const height = Number(roomHeight.value);
  const limit = width / 2 - 0.3;
  const shift = THREE.MathUtils.clamp(Number(roomShift.value), -limit, limit);
  room.scale.set(width, height, depth + ROOM_FRONT);
  room.position.set(shift, height / 2 - 0.003, (ROOM_FRONT - depth) / 2 - 5);
  roomPivot.rotation.y = THREE.MathUtils.degToRad(Number(roomYaw.value));
}

[roomWidth, roomDepth, roomHeight, roomShift, roomYaw].forEach((input) =>
  input.addEventListener("input", updateRoom),
);
updateRoom();

// The room can turn around the camera, so points are converted to the room's own axes
const PIVOT = new THREE.Vector3(0, 0, 5);
const yawRad = () => THREE.MathUtils.degToRad(Number(roomYaw.value));

function rotateAroundPivot(point, angle) {
  const dx = point.x - PIVOT.x;
  const dz = point.z - PIVOT.z;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  return new THREE.Vector3(
    PIVOT.x + dx * cos + dz * sin,
    point.y,
    PIVOT.z - dx * sin + dz * cos,
  );
}

const toRoomFrame = (point) => rotateAroundPivot(point, -yawRad());
const fromRoomFrame = (point) => rotateAroundPivot(point, yawRad());

// LIGHT
const lightAngle = $("light-angle");
const lightIntensity = $("light-intensity");
const lightWarmth = $("light-warmth");
const lightShadow = $("light-shadow");
const COOL = new THREE.Color(0xdbe8ff);
const WARM = new THREE.Color(0xffd7a3);

function updateLight() {
  const angle = THREE.MathUtils.degToRad(Number(lightAngle.value));
  const intensity = Number(lightIntensity.value);
  const color = COOL.clone().lerp(WARM, Number(lightWarmth.value));
  sun.position.set(Math.sin(angle) * 6, 6, Math.cos(angle) * 6);
  sun.intensity = 2.2 * intensity;
  sun.color.copy(color);
  hemi.intensity = 1.6 * intensity;
  hemi.color.copy(color);
  floor.material.opacity = Number(lightShadow.value);
}

[lightAngle, lightIntensity, lightWarmth, lightShadow].forEach((input) =>
  input.addEventListener("input", updateLight),
);
updateLight();

// Estimate brightness and warmth from a 16x16 copy of the photo
function matchLight(image) {
  const small = document.createElement("canvas");
  small.width = 16;
  small.height = 16;
  const context = small.getContext("2d");
  context.drawImage(image, 0, 0, 16, 16);
  const data = context.getImageData(0, 0, 16, 16).data;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < data.length; i += 4) {
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
  }
  const total = (data.length / 4) * 255;
  r /= total;
  g /= total;
  b /= total;
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  lightIntensity.value = THREE.MathUtils.clamp(0.4 + luma, 0.4, 3);
  lightWarmth.value = THREE.MathUtils.clamp(0.5 + (r - b) * 3, 0, 1);
  updateLight();
  showToast("Luz ajustada a la foto.");
}

// BACKGROUND PHOTO
function fitBackground(texture) {
  const ratio = texture.image.width / texture.image.height / (WIDTH / HEIGHT);
  texture.repeat.set(ratio > 1 ? 1 / ratio : 1, ratio > 1 ? 1 : ratio);
  texture.offset.set((1 - texture.repeat.x) / 2, (1 - texture.repeat.y) / 2);
  texture.userData.base = {
    rx: texture.repeat.x,
    ry: texture.repeat.y,
    ox: texture.offset.x,
    oy: texture.offset.y,
  };
}

function setPhoto(url, onLoad) {
  new THREE.TextureLoader().load(
    url,
    (texture) => {
      texture.colorSpace = THREE.SRGBColorSpace;
      fitBackground(texture);
      photoTexture?.dispose();
      photoTexture = texture;
      const { rx, ry, ox, oy } = texture.userData.base;
      roomMaterial.uniforms.uMap.value = texture;
      roomMaterial.uniforms.uRepeat.value.set(rx, ry);
      roomMaterial.uniforms.uOffset.value.set(ox, oy);
      room.visible = true;
      emptyHint.classList.add("is-hidden");
      onLoad?.(texture);
    },
    undefined,
    () => showToast("No se pudo leer la foto."),
  );
}

// Smaller copy of the photo so saved projects stay light
function shrinkPhoto(image) {
  const scale = Math.min(1, MAX_PHOTO / Math.max(image.width, image.height));
  const small = document.createElement("canvas");
  small.width = Math.round(image.width * scale);
  small.height = Math.round(image.height * scale);
  small.getContext("2d").drawImage(image, 0, 0, small.width, small.height);
  return small.toDataURL("image/jpeg", 0.85);
}

const photoInput = $("photo-input");
$("btn-photo").addEventListener("click", () => photoInput.click());

photoInput.addEventListener("change", () => {
  const file = photoInput.files[0];
  photoInput.value = "";
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () =>
    setPhoto(reader.result, (texture) => {
      photoData = shrinkPhoto(texture.image);
      matchLight(texture.image);
    });
  reader.onerror = () => showToast("No se pudo leer la foto.");
  reader.readAsDataURL(file);
});

// FURNITURE
const entries = new Map();

async function loadModel(entry) {
  if (!modelCache.has(entry.id)) {
    const file = entry.file ? await entry.file() : null;
    const url = file ? URL.createObjectURL(file) : entry.url;
    try {
      const gltf = await loader.loadAsync(url);
      gltf.scene.traverse((node) => {
        if (node.isMesh) {
          node.castShadow = true;
          node.receiveShadow = true;
        }
      });
      // Some models have their origin at a corner, so center them on the floor
      const box = new THREE.Box3().setFromObject(gltf.scene);
      const center = box.getCenter(new THREE.Vector3());
      gltf.scene.position.set(-center.x, -box.min.y, -center.z);
      const wrapper = new THREE.Group();
      wrapper.add(gltf.scene);
      modelCache.set(entry.id, wrapper);
    } finally {
      if (file) URL.revokeObjectURL(url);
    }
  }
  return modelCache.get(entry.id).clone(true);
}

// Each item gets its own materials so a light sweep can reveal it from bottom to top
function prepareReveal(holder) {
  const uniforms = {
    uReveal: { value: 1.1 },
    uBase: { value: 0 },
    uHeight: { value: 1 },
  };
  holder.userData.reveal = uniforms;
  holder.traverse((node) => {
    if (!node.isMesh) return;
    node.material = node.material.clone();
    node.material.customProgramCacheKey = () => "reveal";
    node.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying float vRevealY;",
        )
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvRevealY = (modelMatrix * vec4(transformed, 1.0)).y;",
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          "#include <common>\nuniform float uReveal;\nuniform float uBase;\nuniform float uHeight;\nvarying float vRevealY;",
        )
        .replace(
          "void main() {",
          "void main() {\n  float revealRel = (vRevealY - uBase) / max(uHeight, 0.001);\n  if (revealRel > uReveal) discard;",
        )
        .replace(
          "#include <emissivemap_fragment>",
          "#include <emissivemap_fragment>\n  totalEmissiveRadiance += vec3(1.0, 0.72, 0.35) * (1.0 - smoothstep(0.0, 0.2, uReveal - revealRel)) * step(uReveal, 0.999) * 1.8;",
        );
    };
  });
}

async function createItem(id) {
  const entry = entries.get(id);
  if (!entry) throw new Error("model");
  const holder = new THREE.Group();
  holder.add(await loadModel(entry));
  holder.userData.size = new THREE.Box3()
    .setFromObject(holder)
    .getSize(new THREE.Vector3())
    .toArray()
    .map((value) => Math.round(value * 100) / 100);
  prepareReveal(holder);
  holder.userData.isItem = true;
  holder.userData.modelId = id;
  holder.userData.source = entry.source;
  scene.add(holder);
  items.push(holder);
  return holder;
}

async function addItem(id) {
  try {
    const holder = await createItem(id);
    holder.position.x = (((items.length - 1) % 3) - 1) * 0.5;
    select(holder);
    closePanels();
  } catch {
    showToast("No se pudo cargar el mueble.");
  }
}

function findItem(object) {
  let node = object;
  while (node && !node.userData.isItem) node = node.parent;
  return node;
}

function applyMode() {
  const [mode, label, icon] = MODES[modeIndex];
  transform.setMode(mode);
  // Rotation only turns around the vertical axis
  transform.showX = mode !== "rotate";
  transform.showY = true;
  transform.showZ = mode !== "rotate";
  setIcon("btn-mode", icon);
  $("btn-mode").setAttribute("aria-label", label);
}

function select(item) {
  selected = item;
  if (item) transform.attach(item);
  else transform.detach();
  $("btn-delete").disabled = !item;
  $("btn-scale").disabled = !item;
  $("btn-floor").disabled = !item;
}

function clearItems() {
  select(null);
  items.forEach((item) => scene.remove(item));
  items.length = 0;
}

canvas.addEventListener("click", (event) => {
  if (suppressClick || anim) return;
  const rect = canvas.getBoundingClientRect();
  pointer.set(
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    -((event.clientY - rect.top) / rect.height) * 2 + 1,
  );
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(items, true)[0];
  select(hit ? findItem(hit.object) : null);
});

$("btn-mode").addEventListener("click", () => {
  modeIndex = (modeIndex + 1) % MODES.length;
  applyMode();
  showToast(MODES[modeIndex][1]);
});

$("btn-delete").addEventListener("click", () => {
  if (!selected) return;
  const removed = selected;
  select(null);
  scene.remove(removed);
  items.splice(items.indexOf(removed), 1);
});

// CATALOG
const ORIGIN_KEY = "lumia-origin";
const CUBE = "./assets/icons/cube.svg";
let builtIn = [];
let extras = [];
let sessionEntries = [];
let origin = localStorage.getItem(ORIGIN_KEY) === "local" ? "local" : "repo";
let repoWarned = false;
let thumbRenderer = null;
let thumbQueue = Promise.resolve();

const ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const esc = (text) => String(text).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

// Thumbnails for models without one are drawn once and kept in IndexedDB
function makeThumbnail(entry) {
  thumbQueue = thumbQueue
    .then(async () => {
      const cached = await kvGet(`thumb:${entry.id}`);
      if (cached) return cached;
      const model = await loadModel(entry);
      thumbRenderer ??= new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
      });
      thumbRenderer.setSize(128, 128);
      const thumbScene = new THREE.Scene();
      thumbScene.add(new THREE.HemisphereLight(0xffffff, 0x888888, 2.2));
      const light = new THREE.DirectionalLight(0xffffff, 2);
      light.position.set(2, 4, 3);
      thumbScene.add(light, model);
      const box = new THREE.Box3().setFromObject(model);
      const center = box.getCenter(new THREE.Vector3());
      const size = Math.max(
        ...box.getSize(new THREE.Vector3()).toArray(),
        0.01,
      );
      const view = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
      view.position.set(
        center.x + size * 1.4,
        center.y + size * 0.9,
        center.z + size * 1.6,
      );
      view.lookAt(center);
      thumbRenderer.render(thumbScene, view);
      const data = thumbRenderer.domElement.toDataURL("image/webp", 0.8);
      await kvSet(`thumb:${entry.id}`, data);
      return data;
    })
    .catch(() => null);
  return thumbQueue;
}

const thumbObserver = new IntersectionObserver(
  (records) => {
    records.forEach((record) => {
      if (!record.isIntersecting) return;
      thumbObserver.unobserve(record.target);
      const entry = entries.get(record.target.dataset.lazy);
      if (!entry) return;
      makeThumbnail(entry).then((src) => {
        if (src) record.target.src = src;
      });
    });
  },
  { root: $("panel-catalog") },
);

function renderChips() {
  $("chips").replaceChildren();
  $("chips").insertAdjacentHTML(
    "beforeend",
    categories
      .map(
        ([id, name]) =>
          `<li><button class="chip${id === category ? " is-selected" : ""}" type="button" data-category="${esc(id)}">${esc(name)}</button></li>`,
      )
      .join(""),
  );
  document.querySelectorAll(".chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      category = chip.dataset.category;
      renderChips();
      renderCatalog();
    });
  });
}

function renderCatalog() {
  const list = [...entries.values()].filter(
    (entry) => category === "all" || entry.category === category,
  );
  $("catalog").replaceChildren();
  $("catalog").insertAdjacentHTML(
    "beforeend",
    list
      .map(
        (entry) => `
          <li>
            <button class="catalog-item" type="button" data-model="${esc(entry.id)}">
              <img src="${entry.thumb ? esc(entry.thumb) : CUBE}" ${entry.thumb ? "" : `data-lazy="${esc(entry.id)}"`} alt="" />
              <span>${esc(entry.name)}</span>
            </button>
          </li>`,
      )
      .join(""),
  );
  document.querySelectorAll(".catalog-item").forEach((button) => {
    button.addEventListener("click", () => addItem(button.dataset.model));
  });
  document.querySelectorAll(".catalog-item img").forEach((img) => {
    if (img.dataset.lazy) thumbObserver.observe(img);
    else {
      img.addEventListener(
        "error",
        () => {
          img.dataset.lazy = img.closest("button").dataset.model;
          img.src = CUBE;
          thumbObserver.observe(img);
        },
        { once: true },
      );
    }
  });
}

function rebuildEntries() {
  entries.clear();
  [...builtIn, ...extras].forEach((entry) => entries.set(entry.id, entry));
  renderChips();
  renderCatalog();
}

function showNote(text, withButton = false) {
  $("catalog-note").textContent = text;
  $("catalog-note").classList.remove("is-collapsed");
  $("btn-reconnect").classList.toggle("is-collapsed", !withButton);
}

function updateOriginUi() {
  document.querySelectorAll(".option-btn[data-origin]").forEach((button) => {
    button.classList.toggle("is-selected", button.dataset.origin === origin);
  });
  $("btn-folder").classList.toggle("is-collapsed", origin !== "local");
  $("btn-rescan").classList.toggle("is-collapsed", origin !== "local");
}

function setOrigin(value) {
  origin = value;
  localStorage.setItem(ORIGIN_KEY, value);
  updateOriginUi();
}

async function loadFolder() {
  if (sessionEntries.length) {
    extras = sessionEntries;
    return;
  }
  const handle = await kvGet("folder");
  if (!handle) {
    showNote(
      "Elige una carpeta con modelos .glb en Proyecto, o suéltala aquí.",
    );
    return;
  }
  if (!(await hasReadPermission(handle))) {
    showNote("Hace falta permiso para leer la carpeta.", true);
    return;
  }
  extras = await scanFolder(handle);
  if (!extras.length) showNote("La carpeta no tiene archivos .glb.");
}

async function loadExtras() {
  extras = [];
  $("catalog-note").classList.add("is-collapsed");
  $("btn-reconnect").classList.add("is-collapsed");
  try {
    if (origin === "repo") extras = await fetchRepoModels();
    else await loadFolder();
  } catch {
    if (origin === "local") showToast("No se pudo leer la carpeta.");
    else if (!repoWarned) {
      repoWarned = true;
      showToast("No se pudo cargar el repo de modelos.");
    }
  }
  rebuildEntries();
  updateOriginUi();
  if (!entries.size && $("catalog-note").classList.contains("is-collapsed")) {
    showNote(
      origin === "local"
        ? "Aún no hay modelos. Elige una carpeta con archivos .glb en Proyecto."
        : "Aún no hay modelos en el repo.",
    );
  }
}

async function useHandle(handle) {
  await kvSet("folder", handle);
  sessionEntries = [];
  setOrigin("local");
  await loadExtras();
  showToast(
    "Los modelos que importes son responsabilidad de quien los importa. Revisa su licencia y da el crédito que exija.",
    6000,
  );
}

async function chooseFolder() {
  try {
    if (window.showDirectoryPicker) {
      await useHandle(
        await window.showDirectoryPicker({
          id: "lumia-models",
          mode: "read",
        }),
      );
    } else {
      $("folder-input").click();
    }
  } catch (error) {
    if (error.name !== "AbortError") showToast("No se pudo abrir la carpeta.");
  }
}

$("btn-folder").addEventListener("click", chooseFolder);
$("btn-rescan").addEventListener("click", loadExtras);
$("btn-reconnect").addEventListener("click", async () => {
  try {
    const handle = await kvGet("folder");
    if (handle && (await hasReadPermission(handle, true))) await loadExtras();
  } catch {
    showToast("No se pudo abrir la carpeta.");
  }
});

$("folder-input").addEventListener("change", async () => {
  sessionEntries = await scanFiles($("folder-input").files);
  $("folder-input").value = "";
  setOrigin("local");
  await loadExtras();
  showToast(
    "En este navegador la carpeta solo dura hasta cerrar la app. En Chrome o Edge se guarda.",
    5000,
  );
});

document.querySelectorAll(".option-btn[data-origin]").forEach((button) => {
  button.addEventListener("click", () => {
    setOrigin(button.dataset.origin);
    loadExtras();
  });
});

["panel-catalog", "stage"].forEach((id) => {
  $(id).addEventListener("dragover", (event) => event.preventDefault());
  $(id).addEventListener("drop", async (event) => {
    event.preventDefault();
    try {
      const handle =
        await event.dataTransfer.items[0]?.getAsFileSystemHandle?.();
      if (handle?.kind === "directory") await useHandle(handle);
      else showToast("Suelta una carpeta con modelos .glb.");
    } catch {
      showToast("No se pudo abrir la carpeta.");
    }
  });
});

async function loadCatalog() {
  try {
    const response = await fetch("./assets/models/catalog.json");
    if (!response.ok) throw new Error("catalog");
    const data = await response.json();
    categories = data.categories;
    builtIn = [];
    rebuildEntries();
  } catch {
    showToast("No se pudo cargar el catálogo.");
  }
  await loadExtras();
}

// ANIMATION OPTIONS
function setAnimation(id) {
  if (!ANIMATIONS.some(([key]) => key === id)) return;
  animType = id;
  document.querySelectorAll(".option-btn[data-animation]").forEach((button) => {
    button.classList.toggle("is-selected", button.dataset.animation === id);
  });
}

$("animations").insertAdjacentHTML(
  "beforeend",
  ANIMATIONS.map(
    ([id, name]) =>
      `<li><button class="option-btn" type="button" data-animation="${id}">${name}</button></li>`,
  ).join(""),
);

document.querySelectorAll(".option-btn[data-animation]").forEach((button) => {
  button.addEventListener("click", () => {
    setAnimation(button.dataset.animation);
    closePanels();
    if (items.length) startPlayback(false);
  });
});
setAnimation(animType);

function setMotion(id) {
  if (!MOTIONS.some(([key]) => key === id)) return;
  motionType = id;
  document.querySelectorAll(".option-btn[data-motion]").forEach((button) => {
    button.classList.toggle("is-selected", button.dataset.motion === id);
  });
}

$("motions").insertAdjacentHTML(
  "beforeend",
  MOTIONS.map(
    ([id, name]) =>
      `<li><button class="option-btn" type="button" data-motion="${id}">${name}</button></li>`,
  ).join(""),
);

document.querySelectorAll(".option-btn[data-motion]").forEach((button) => {
  button.addEventListener("click", () => {
    setMotion(button.dataset.motion);
    closePanels();
    if (items.length) startPlayback(false);
  });
});
setMotion(motionType);

function setEffect(id, on) {
  if (!(id in effects)) return;
  effects[id] = on;
  document.querySelectorAll(".option-btn[data-effect]").forEach((button) => {
    if (button.dataset.effect === id)
      button.classList.toggle("is-selected", on);
  });
}

$("effects").insertAdjacentHTML(
  "beforeend",
  EFFECTS.map(
    ([id, name]) =>
      `<li><button class="option-btn" type="button" data-effect="${id}">${name}</button></li>`,
  ).join(""),
);

document.querySelectorAll(".option-btn[data-effect]").forEach((button) => {
  button.addEventListener("click", () => {
    setEffect(button.dataset.effect, !effects[button.dataset.effect]);
    closePanels();
    if (items.length) startPlayback(false);
  });
});

// ANIMATION
const clamp = (value) => Math.min(1, Math.max(0, value));
const smooth = (p) => p * p * (3 - 2 * p);
const easeOutCubic = (p) => 1 - (1 - p) ** 3;
const easeOutBack = (p, c1 = 1.70158) =>
  1 + (c1 + 1) * (p - 1) ** 3 + c1 * (p - 1) ** 2;
const easeOutQuart = (p) => 1 - (1 - p) ** 4;

// One quick fall and a single small rebound, as a share of the drop height
function dropOffset(p) {
  const fall = 0.7;
  if (p < fall) return 1 - (p / fall) ** 2;
  const u = (p - fall) / (1 - fall);
  return 0.12 * Math.sin(Math.PI * u) * (1 - u);
}

function setReveal(item, value) {
  const { uReveal, uBase, uHeight } = item.userData.reveal;
  uReveal.value = value;
  uBase.value = item.position.y;
  uHeight.value = (item.userData.size?.[1] ?? 1) * item.scale.y;
  item.traverse((node) => {
    if (node.isMesh) node.castShadow = value > 0.55;
  });
}

// The item starts hidden inside the nearest wall and slides into the room
function slideFromWall(item, p) {
  const { position, scale } = item.userData.base;
  const half = Number(roomWidth.value) / 2;
  const limit = half - 0.3;
  const shift = THREE.MathUtils.clamp(Number(roomShift.value), -limit, limit);
  const spot = toRoomFrame(position);
  const walls = [
    { dx: 0, dz: -1, gap: spot.z + Number(roomDepth.value) },
    { dx: -1, dz: 0, gap: spot.x - (shift - half) },
    { dx: 1, dz: 0, gap: shift + half - spot.x },
  ];
  const wall = walls.reduce((a, b) =>
    Math.abs(b.gap) < Math.abs(a.gap) ? b : a,
  );
  const extent = (Math.max(...(item.userData.size ?? [1])) * scale.x) / 2;
  const reach = Math.max(wall.gap, 0) + extent + 0.3;
  const distance = (1 - easeOutCubic(p)) * reach;
  const way = fromRoomFrame(
    new THREE.Vector3(PIVOT.x + wall.dx, 0, PIVOT.z + wall.dz),
  ).sub(PIVOT);
  item.position.x += way.x * distance;
  item.position.z += way.z * distance;
}

function applyAnimation(item, p) {
  const { position, rotation, scale } = item.userData.base;
  item.visible = p > 0;
  item.position.copy(position);
  item.rotation.copy(rotation);
  item.scale.copy(scale);
  setReveal(item, animType === "sweep" ? smooth(p) * 1.1 : 1.1);
  if (animType === "drop") {
    item.position.y = position.y + DROP_HEIGHT * dropOffset(p);
    return;
  }
  if (animType === "soft") {
    item.position.y = position.y + SOFT_DROP_HEIGHT * (1 - easeOutQuart(p));
    return;
  }
  if (animType === "wall") return slideFromWall(item, p);
  if (animType === "sweep") return;
  if (animType === "spin") {
    const grow = SPIN_START + (1 - SPIN_START) * easeOutBack(p, 0.8);
    item.scale.multiplyScalar(grow);
    item.rotation.y = rotation.y + (1 - easeOutCubic(p)) * SPIN_TURN;
    return;
  }
  item.scale.multiplyScalar(Math.max(easeOutBack(p), 0.0001));
}

// Moves are small and stay inside the room so the projected photo does not stretch
function applyMotion(progress) {
  updateCamera();
  if (motionType === "dolly-in") camera.position.z = 5 - DOLLY * progress;
  if (motionType === "dolly-out") {
    camera.position.z = 5 - DOLLY * (1 - progress);
  }
  if (motionType !== "slide-right" && motionType !== "slide-left") return;
  const side = motionType === "slide-right" ? 1 : -1;
  const depth = Number(roomDepth.value);
  const tilt = THREE.MathUtils.degToRad(Number(camTilt.value));
  // The slide starts at the photo view and stops well before the side wall
  const half = Number(roomWidth.value) / 2;
  const limit = half - 0.3;
  const shift = THREE.MathUtils.clamp(Number(roomShift.value), -limit, limit);
  const gap = side > 0 ? half + shift : half - shift;
  camera.position.x = side * Math.min(SLIDE, gap * 0.25) * progress;
  // Aim at the point where the original view hits the back wall
  camera.lookAt(
    0,
    Number(camHeight.value) + (5 + depth) * Math.tan(tilt),
    -depth,
  );
  camera.fov = Number(camFov.value) / SLIDE_ZOOM;
  camera.updateProjectionMatrix();
}

function resetMotion() {
  dust.visible = false;
  updateCamera();
}

const animationLength = () =>
  (items.length - 1) * STAGGER + ITEM_DURATION + HOLD;

// Soft dust specks drift inside the room while the animation plays
const dust = new THREE.Points(
  new THREE.BufferGeometry().setAttribute(
    "position",
    new THREE.BufferAttribute(new Float32Array(DUST_COUNT * 3), 3),
  ),
  new THREE.PointsMaterial({
    size: 0.05,
    color: 0xfff1d6,
    map: (() => {
      const canvasDust = document.createElement("canvas");
      canvasDust.width = 64;
      canvasDust.height = 64;
      const context = canvasDust.getContext("2d");
      const glow = context.createRadialGradient(32, 32, 0, 32, 32, 32);
      glow.addColorStop(0, "rgba(255,255,255,1)");
      glow.addColorStop(1, "rgba(255,255,255,0)");
      context.fillStyle = glow;
      context.fillRect(0, 0, 64, 64);
      return new THREE.CanvasTexture(canvasDust);
    })(),
    transparent: true,
    opacity: 0.6,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  }),
);
dust.visible = false;
dust.frustumCulled = false;
roomPivot.add(dust);
const dustBase = new Float32Array(DUST_COUNT * 3);
const dustPhase = new Float32Array(DUST_COUNT);

// Fixed seed, so every playback and every video has the same dust
function seedDust() {
  let seed = 7;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const width = Number(roomWidth.value);
  const depth = Number(roomDepth.value);
  const height = Number(roomHeight.value);
  const shift = Number(roomShift.value);
  for (let i = 0; i < DUST_COUNT; i++) {
    dustBase[i * 3] = shift + (random() - 0.5) * (width - 0.4);
    dustBase[i * 3 + 1] = 0.2 + random() * (height - 0.4);
    dustBase[i * 3 + 2] = -depth + 0.2 + random() * (depth + 3) - 5;
    dustPhase[i] = random() * Math.PI * 2;
  }
}

function updateDust(t) {
  dust.visible = effects.dust;
  if (!effects.dust) return;
  const span = Math.max(Number(roomHeight.value) - 0.4, 0.5);
  const attribute = dust.geometry.attributes.position;
  for (let i = 0; i < DUST_COUNT; i++) {
    const phase = dustPhase[i];
    attribute.array[i * 3] =
      dustBase[i * 3] + Math.sin(t * 0.35 + phase) * 0.12;
    attribute.array[i * 3 + 1] =
      0.2 +
      ((dustBase[i * 3 + 1] - 0.2 + t * 0.04) % span) +
      Math.sin(t * 0.5 + phase) * 0.04;
    attribute.array[i * 3 + 2] =
      dustBase[i * 3 + 2] + Math.cos(t * 0.3 + phase) * 0.1;
  }
  attribute.needsUpdate = true;
}

// A short push toward each item while it appears
function applyPunch(t) {
  let pulse = 0;
  let focus = null;
  items.forEach((item, index) => {
    const x = (t - index * STAGGER - 0.15) / 1.0;
    if (x <= 0 || x >= 1) return;
    const value = Math.sin(Math.PI * x) ** 2;
    if (value > pulse) {
      pulse = value;
      focus = item;
    }
  });
  if (!focus) return;
  camera.fov /= 1 + PUNCH_ZOOM * pulse;
  camera.updateProjectionMatrix();
  const target = new THREE.Vector3();
  focus.getWorldPosition(target);
  target.y += ((focus.userData.size?.[1] ?? 1) * focus.scale.y) / 2;
  const look = new THREE.Matrix4().lookAt(camera.position, target, camera.up);
  camera.quaternion.slerp(
    new THREE.Quaternion().setFromRotationMatrix(look),
    0.3 * pulse,
  );
}

// Sets the whole scene for a given time and tells if the animation is over
function frameAt(t) {
  items.forEach((item, index) =>
    applyAnimation(item, clamp((t - index * STAGGER) / ITEM_DURATION)),
  );
  const total = animationLength();
  if (motionType !== "none" || effects.punch) updateCamera();
  if (motionType !== "none") applyMotion(smooth(clamp(t / total)));
  if (effects.punch) applyPunch(t);
  updateDust(t);
  return t > total;
}

function stepAnimation() {
  if (frameAt((performance.now() - anim.start) / 1000)) finishAnimation();
}

function prepareBase() {
  seedDust();
  items.forEach((item) => {
    item.userData.base = {
      position: item.position.clone(),
      rotation: item.rotation.clone(),
      scale: item.scale.clone(),
    };
  });
}

function setPlayingUi(playing, recording) {
  $("btn-play").disabled = playing;
  $("btn-record").disabled = playing;
  $("btn-record").classList.toggle("is-recording", recording);
  setIcon("btn-record", recording ? "stop" : "record");
}

function startPlayback(withRecording) {
  if (anim) return;
  if (!items.length) return showToast("Añade al menos un mueble.");
  if (withRecording && !startRecording()) return;
  closePanels();
  select(null);
  grid.visible = false;
  roomEdges.visible = false;
  prepareBase();
  anim = { start: performance.now() };
  setPlayingUi(true, withRecording);
}

function finishAnimation() {
  anim = null;
  items.forEach((item) => {
    applyAnimation(item, 1);
    item.visible = true;
  });
  resetMotion();
  updateGuides();
  if (recorder) recorder.stop();
  setPlayingUi(false, false);
}

$("btn-play").addEventListener("click", () => startPlayback(false));
$("btn-record").addEventListener("click", recordVideo);

// RECORDING
function startRecording() {
  try {
    const type = ["video/webm;codecs=vp9", "video/webm"].find((t) =>
      MediaRecorder.isTypeSupported(t),
    );
    recordedChunks = [];
    recorder = new MediaRecorder(canvas.captureStream(30), {
      mimeType: type,
      videoBitsPerSecond: 8000000,
    });
    recorder.ondataavailable = (event) => recordedChunks.push(event.data);
    recorder.onstop = () => {
      downloadBlob(
        new Blob(recordedChunks, { type: "video/webm" }),
        "lumia.webm",
      );
      recorder = null;
      showToast("Video guardado.");
    };
    recorder.start();
    return true;
  } catch {
    recorder = null;
    showToast("Este navegador no permite grabar video.");
    return false;
  }
}

// VIDEO EXPORT
const ENCODERS = [
  {
    codec: "avc1.640028",
    ext: "mp4",
    type: "video/mp4",
    make: () => {
      const target = new Mp4Target();
      const muxer = new Mp4Muxer({
        target,
        video: { codec: "avc", width: WIDTH, height: HEIGHT },
        fastStart: "in-memory",
      });
      return { target, muxer };
    },
  },
  {
    codec: "vp09.00.40.08",
    ext: "webm",
    type: "video/webm",
    make: () => {
      const target = new WebmTarget();
      const muxer = new WebmMuxer({
        target,
        video: { codec: "V_VP9", width: WIDTH, height: HEIGHT, frameRate: FPS },
      });
      return { target, muxer };
    },
  },
];

async function findEncoder() {
  if (!("VideoEncoder" in window)) return null;
  for (const option of ENCODERS) {
    try {
      const { supported } = await VideoEncoder.isConfigSupported({
        codec: option.codec,
        width: WIDTH,
        height: HEIGHT,
        bitrate: BITRATE,
        framerate: FPS,
      });
      if (supported) return option;
    } catch {
      continue;
    }
  }
  return null;
}

const idle = () => new Promise((resolve) => setTimeout(resolve, 0));

// Frames are drawn one by one at a fixed time step, so the video does not depend on how fast the PC renders
async function recordVideo() {
  if (anim) return;
  if (!items.length) return showToast("Añade al menos un mueble.");
  const option = await findEncoder();
  if (!option) return startPlayback(true);
  closePanels();
  select(null);
  grid.visible = false;
  roomEdges.visible = false;
  prepareBase();
  anim = { export: true };
  setPlayingUi(true, true);
  renderer.setAnimationLoop(null);
  let failure = null;
  try {
    const { target, muxer } = option.make();
    const encoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (error) => (failure = error),
    });
    encoder.configure({
      codec: option.codec,
      width: WIDTH,
      height: HEIGHT,
      bitrate: BITRATE,
      framerate: FPS,
    });
    const frames = Math.ceil(animationLength() * FPS) + 1;
    for (let i = 0; i < frames && !failure; i++) {
      frameAt(i / FPS);
      renderer.render(scene, camera);
      const frame = new VideoFrame(canvas, {
        timestamp: Math.round((i * 1e6) / FPS),
        duration: Math.round(1e6 / FPS),
      });
      encoder.encode(frame, { keyFrame: i % FPS === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 6) await idle();
      if (i % 6 === 0) {
        showToast(`Grabando ${Math.round((i / frames) * 100)}%`, 2000);
        await idle();
      }
    }
    await encoder.flush();
    if (failure) throw failure;
    muxer.finalize();
    downloadBlob(
      new Blob([target.buffer], { type: option.type }),
      `lumia.${option.ext}`,
    );
    showToast("Video guardado.");
  } catch {
    showToast("No se pudo grabar el video.");
  } finally {
    items.forEach((item) => {
      applyAnimation(item, 1);
      item.visible = true;
    });
    resetMotion();
    anim = null;
    updateGuides();
    setPlayingUi(false, false);
    renderer.setAnimationLoop(loop);
  }
}

// PROJECT
function saveProject() {
  const data = {
    version: 1,
    animation: animType,
    motion: motionType,
    effects: { ...effects },
    photo: photoData,
    camera: { fov: camFov.value, height: camHeight.value, tilt: camTilt.value },
    room: {
      width: roomWidth.value,
      depth: roomDepth.value,
      height: roomHeight.value,
      shift: roomShift.value,
      yaw: roomYaw.value,
    },
    light: {
      angle: lightAngle.value,
      intensity: lightIntensity.value,
      warmth: lightWarmth.value,
      shadow: lightShadow.value,
    },
    items: items.map((item) => ({
      id: item.userData.modelId,
      position: item.position.toArray(),
      rotation: [item.rotation.x, item.rotation.y, item.rotation.z],
      scale: item.scale.toArray(),
    })),
  };
  downloadBlob(
    new Blob([JSON.stringify(data)], { type: "application/json" }),
    "proyecto-lumia.json",
  );
  closePanels();
  showToast("Proyecto guardado.");
}

async function openProject(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.version !== 1 || !Array.isArray(data.items))
      throw new Error("project");
    let missing = 0;
    clearItems();
    camFov.value = num(data.camera?.fov, 55);
    camHeight.value = num(data.camera?.height, 1.4);
    camTilt.value = num(data.camera?.tilt, -8);
    lightAngle.value = num(data.light?.angle, 35);
    lightIntensity.value = num(data.light?.intensity, 1);
    lightWarmth.value = num(data.light?.warmth, 0.6);
    lightShadow.value = num(data.light?.shadow, 0.3);
    roomWidth.value = num(data.room?.width, 5);
    roomDepth.value = num(data.room?.depth, 4);
    roomHeight.value = num(data.room?.height, 2.6);
    roomShift.value = num(data.room?.shift, 0);
    roomYaw.value = num(data.room?.yaw, 0);
    updateRoom();
    updateCamera();
    updateLight();
    setAnimation(data.animation);
    setMotion(data.motion);
    Object.keys(effects).forEach((id) =>
      setEffect(id, data.effects?.[id] === true),
    );
    photoData = null;
    if (
      typeof data.photo === "string" &&
      data.photo.startsWith("data:image/")
    ) {
      setPhoto(data.photo, () => (photoData = data.photo));
    }
    for (const entry of data.items) {
      if (!entries.has(entry.id)) {
        missing += 1;
        continue;
      }
      const holder = await createItem(entry.id);
      const [px, py, pz] = [0, 1, 2].map((i) => num(entry.position?.[i], 0));
      const [rx, ry, rz] = [0, 1, 2].map((i) => num(entry.rotation?.[i], 0));
      const [sx, sy, sz] = [0, 1, 2].map((i) =>
        THREE.MathUtils.clamp(num(entry.scale?.[i], 1), 0.05, 20),
      );
      holder.position.set(px, py, pz);
      holder.rotation.set(rx, ry, rz);
      holder.scale.set(sx, sy, sz);
    }
    closePanels();
    showToast(
      missing
        ? `Proyecto abierto. Faltan ${missing} muebles de otro origen de modelos.`
        : "Proyecto abierto.",
    );
  } catch {
    showToast("El archivo no es un proyecto válido.");
  }
}

const projectInput = $("project-input");
$("btn-save").addEventListener("click", saveProject);
$("btn-open").addEventListener("click", () => projectInput.click());
projectInput.addEventListener("change", () => {
  const file = projectInput.files[0];
  projectInput.value = "";
  if (file) openProject(file);
});

// SETTINGS
const CREDITS_LINE =
  "Modelos 3D: Amazon Berkeley Objects (Amazon.com), CC BY 4.0, creativecommons.org/licenses/by/4.0";
const MODELS_CACHE = "modelos-v1";
const sceneUsesAbo = () => items.some((item) => item.userData.source === "abo");

async function updateStorage() {
  try {
    const { usage = 0 } = await navigator.storage.estimate();
    $("storage-used").textContent =
      `Espacio usado: ${(usage / 1048576).toFixed(1)} MB`;
  } catch {
    $("storage-used").textContent = "";
  }
}

$("btn-project").addEventListener("click", () => {
  $("btn-copy-credits").parentElement.classList.toggle(
    "is-collapsed",
    !sceneUsesAbo(),
  );
  updateStorage();
});

$("btn-floor").addEventListener("click", () => {
  if (selected) selected.position.y = 0;
});

$("btn-scale").addEventListener("click", () => {
  if (selected) selected.scale.set(1, 1, 1);
});

$("btn-clear").addEventListener("click", () => {
  $("cache-confirm").classList.remove("is-collapsed");
});

$("btn-clear-no").addEventListener("click", () => {
  $("cache-confirm").classList.add("is-collapsed");
});

$("btn-clear-yes").addEventListener("click", async () => {
  try {
    const before = (await navigator.storage.estimate()).usage ?? 0;
    await caches.delete(MODELS_CACHE);
    await kvClearPrefix("thumb:");
    modelCache.clear();
    const after = (await navigator.storage.estimate()).usage ?? 0;
    const freed = (Math.max(before - after, 0) / 1048576).toFixed(1);
    showToast(`Caché borrada. Se liberaron ${freed} MB.`);
  } catch {
    showToast("No se pudo borrar la caché.");
  }
  $("cache-confirm").classList.add("is-collapsed");
  updateStorage();
});

$("btn-credits").addEventListener("click", () => {
  closePanels();
  $("panel-credits").classList.add("is-open");
});

$("btn-credits-back").addEventListener("click", () => {
  closePanels();
  togglePanel("panel-project");
});

$("btn-copy-credits").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(CREDITS_LINE);
    showToast("Créditos copiados.");
  } catch {
    showToast("No se pudo copiar el texto.");
  }
});

// AI POSITIONING
const round = (value, digits = 2) =>
  Math.round(value * 10 ** digits) / 10 ** digits;

// Photo coordinates: u goes left to right and v goes top to bottom over the original photo
const photoWindow = () =>
  photoTexture?.userData.base ?? { rx: 1, ry: 1, ox: 0, oy: 0 };

function photoToNdc(u, v) {
  const { rx, ry, ox, oy } = photoWindow();
  return new THREE.Vector2(
    ((u - ox) / rx) * 2 - 1,
    ((1 - v - oy) / ry) * 2 - 1,
  );
}

function ndcToPhoto(ndc) {
  const { rx, ry, ox, oy } = photoWindow();
  return {
    u: ox + rx * (ndc.x * 0.5 + 0.5),
    v: 1 - (oy + ry * (ndc.y * 0.5 + 0.5)),
  };
}

// The ray goes through the calibrated camera, not through the moving one
function photoRay(u, v) {
  const ndc = photoToNdc(u, v);
  const origin = restCamera.position.clone();
  const direction = new THREE.Vector3(ndc.x, ndc.y, 0.5)
    .unproject(restCamera)
    .sub(origin)
    .normalize();
  return { origin, direction };
}

// Finds the 3D spot behind a point of the photo and puts the item there
function placeFromPhoto(item, { surface, u, v, facing, scale }) {
  const { origin, direction } = photoRay(u, v);
  const yaw = yawRad();
  const size = item.userData.size ?? [1, 1, 1];
  item.scale.setScalar(scale);
  if (surface === "floor") {
    if (direction.y >= -0.001) return false;
    const point = origin
      .clone()
      .addScaledVector(direction, -origin.y / direction.y);
    item.position.set(point.x, 0, point.z);
  } else {
    const half = Number(roomWidth.value) / 2;
    const limit = half - 0.3;
    const shift = THREE.MathUtils.clamp(Number(roomShift.value), -limit, limit);
    const cos = Math.cos(-yaw);
    const sin = Math.sin(-yaw);
    const axis = surface === "back" ? "z" : "x";
    const plane = {
      back: -Number(roomDepth.value),
      left: shift - half,
      right: shift + half,
    }[surface];
    const start = toRoomFrame(origin);
    const way = new THREE.Vector3(
      direction.x * cos + direction.z * sin,
      direction.y,
      -direction.x * sin + direction.z * cos,
    );
    if (Math.abs(way[axis]) < 1e-4) return false;
    const reach = (plane - start[axis]) / way[axis];
    if (reach <= 0) return false;
    const hit = start.clone().addScaledVector(way, reach);
    hit[axis] += surface === "right" ? -0.02 : 0.02;
    const world = fromRoomFrame(hit);
    item.position.set(world.x, hit.y - (size[1] * scale) / 2, world.z);
  }
  item.rotation.set(0, yaw + THREE.MathUtils.degToRad(facing), 0);
  return true;
}

function sceneState() {
  const categoryNames = new Map(categories);
  const { rx, ry } = photoWindow();
  const image = photoTexture?.image;
  return {
    photo: image
      ? {
          width: image.width,
          height: image.height,
          visibleWidth: round(rx),
          visibleHeight: round(ry),
        }
      : null,
    camera: {
      fov: Number(camFov.value),
      height: Number(camHeight.value),
      tilt: Number(camTilt.value),
    },
    room: {
      width: Number(roomWidth.value),
      depth: Number(roomDepth.value),
      height: Number(roomHeight.value),
      shift: Number(roomShift.value),
      yaw: Number(roomYaw.value),
    },
    light: {
      angle: Number(lightAngle.value),
      intensity: Number(lightIntensity.value),
      warmth: Number(lightWarmth.value),
      shadow: Number(lightShadow.value),
    },
    items: items.map((item, index) => {
      const entry = entries.get(item.userData.modelId);
      const where = ndcToPhoto(item.position.clone().project(restCamera));
      return {
        ref: index + 1,
        name: entry?.name ?? item.userData.modelId,
        category: categoryNames.get(entry?.category) ?? "sin categoría",
        size: item.userData.size ?? [1, 1, 1],
        where: { u: round(where.u, 3), v: round(where.v, 3) },
        rotationY: round(
          THREE.MathUtils.radToDeg(item.rotation.y) - Number(roomYaw.value),
          1,
        ),
        scale: round(item.scale.x),
      };
    }),
  };
}

function applySceneCode(text) {
  let scene;
  try {
    scene = parseSceneCode(text);
  } catch (error) {
    showToast(error.message);
    return;
  }
  const inputs = {
    camera: { fov: camFov, height: camHeight, tilt: camTilt },
    room: {
      width: roomWidth,
      depth: roomDepth,
      height: roomHeight,
      shift: roomShift,
      yaw: roomYaw,
    },
    light: {
      angle: lightAngle,
      intensity: lightIntensity,
      warmth: lightWarmth,
      shadow: lightShadow,
    },
  };
  Object.entries(inputs).forEach(([group, fields]) => {
    Object.entries(fields).forEach(([key, input]) => {
      if (scene[group][key] !== undefined) input.value = scene[group][key];
    });
  });
  updateRoom();
  updateCamera();
  updateLight();
  let placed = 0;
  let failed = 0;
  scene.items.forEach((spec) => {
    const item = items[spec.ref - 1];
    if (!item) return;
    if (spec.surface) {
      if (placeFromPhoto(item, spec)) placed += 1;
      else failed += 1;
      return;
    }
    item.position.set(...spec.position);
    item.rotation.set(0, THREE.MathUtils.degToRad(spec.rotationY), 0);
    item.scale.setScalar(spec.scale);
    placed += 1;
  });
  select(null);
  closePanels();
  showToast(
    `Escena ajustada con ${placed} muebles.${failed ? ` ${failed} quedaron sin colocar porque su punto no cae sobre la superficie.` : ""}`,
    failed ? 5000 : 2600,
  );
}

// Labeled lines every 0.1 so the AI can read photo coordinates
function drawGrid(context, width, height, toX, toY) {
  context.save();
  context.font = `${Math.round(width / 40)}px sans-serif`;
  const line = (x1, y1, x2, y2) => {
    context.beginPath();
    context.moveTo(x1, y1);
    context.lineTo(x2, y2);
    context.stroke();
  };
  for (let i = 0; i <= 10; i++) {
    const value = i / 10;
    const x = toX(value);
    const y = toY(value);
    [
      ["rgba(0,0,0,0.6)", Math.max(3, width / 400)],
      ["rgba(255,255,255,0.85)", Math.max(1, width / 900)],
    ].forEach(([color, thickness]) => {
      context.strokeStyle = color;
      context.lineWidth = thickness;
      if (x >= 0 && x <= width) line(x, 0, x, height);
      if (y >= 0 && y <= height) line(0, y, width, y);
    });
    const label = value.toFixed(1);
    const box = context.measureText(label).width + 6;
    const size = Math.round(width / 40);
    context.fillStyle = "rgba(0,0,0,0.7)";
    if (x >= 0 && x <= width) context.fillRect(x + 2, 2, box, size + 4);
    if (y >= 0 && y <= height) context.fillRect(2, y + 2, box, size + 4);
    context.fillStyle = "#fff";
    if (x >= 0 && x <= width) context.fillText(label, x + 5, size);
    if (y >= 0 && y <= height) context.fillText(label, 5, y + size);
  }
  context.restore();
}

async function savePhotoGrid() {
  if (!photoData) return showToast("Primero elige una foto.");
  try {
    const image = new Image();
    image.src = photoData;
    await image.decode();
    const out = document.createElement("canvas");
    out.width = image.width;
    out.height = image.height;
    const context = out.getContext("2d");
    context.drawImage(image, 0, 0);
    drawGrid(
      context,
      out.width,
      out.height,
      (u) => u * out.width,
      (v) => v * out.height,
    );
    out.toBlob(
      (blob) => blob && downloadBlob(blob, "foto-con-cuadricula.jpg"),
      "image/jpeg",
      0.9,
    );
  } catch {
    showToast("No se pudo preparar la foto.");
  }
}

// The capture shows the room box in orange and the same grid, so the AI can compare it with the photo
function saveSceneCapture() {
  if (!photoTexture) return showToast("Primero elige una foto.");
  if (anim) return;
  grid.visible = true;
  roomEdges.visible = true;
  renderer.render(scene, camera);
  const out = document.createElement("canvas");
  out.width = 540;
  out.height = 960;
  const context = out.getContext("2d");
  context.drawImage(canvas, 0, 0, out.width, out.height);
  updateGuides();
  const { rx, ry, ox, oy } = photoWindow();
  drawGrid(
    context,
    out.width,
    out.height,
    (u) => ((u - ox) / rx) * out.width,
    (v) => (1 - (1 - v - oy) / ry) * out.height,
  );
  out.toBlob(
    (blob) => blob && downloadBlob(blob, "lumia-escena.jpg"),
    "image/jpeg",
    0.9,
  );
}

async function copyPrompt(mode) {
  try {
    await navigator.clipboard.writeText(buildPrompt(sceneState(), mode));
    showToast(
      "Prompt copiado. Pégalo en la IA con las imágenes adjuntas.",
      4000,
    );
  } catch {
    showToast("No se pudo copiar el prompt.");
  }
}

$("btn-ai").addEventListener("click", () => {
  closePanels();
  $("panel-ai").classList.add("is-open");
});

$("btn-ai-back").addEventListener("click", () => {
  closePanels();
  togglePanel("panel-project");
});

$("btn-ai-grid").addEventListener("click", savePhotoGrid);
$("btn-ai-capture").addEventListener("click", saveSceneCapture);
$("btn-ai-copy").addEventListener("click", () => copyPrompt("initial"));
$("btn-ai-adjust").addEventListener("click", () => copyPrompt("adjust"));
$("btn-ai-apply").addEventListener("click", () => {
  applySceneCode($("ai-code").value);
});

// Long press on a touch screen and right click must not open the browser menu
document.addEventListener("contextmenu", (event) => {
  if (!event.target.closest("textarea, input")) event.preventDefault();
});

// Fade the panel while a slider is dragged so the photo underneath stays visible
document.querySelectorAll(".panel input[type='range']").forEach((input) => {
  input.addEventListener("pointerdown", () => {
    input.closest(".panel").classList.add("is-adjusting");
  });
});
window.addEventListener("pointerup", () => {
  panels.forEach((panel) => panel.classList.remove("is-adjusting"));
});

// START
applyMode();
select(null);
await loadCatalog();

// App shortcuts open a panel through the URL hash
const HASH_PANELS = {
  add: "panel-catalog",
  scene: "panel-camera",
  project: "panel-project",
};
if (HASH_PANELS[location.hash.slice(1)]) {
  togglePanel(HASH_PANELS[location.hash.slice(1)]);
}
function loop() {
  if (anim && !anim.export) stepAnimation();
  renderer.render(scene, camera);
}
renderer.setAnimationLoop(loop);

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {
    showToast("No se pudo activar el modo sin conexión.");
  });
}
