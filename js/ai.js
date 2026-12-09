export const LIMITS = {
  fov: [30, 120],
  height: [0.3, 3],
  tilt: [-45, 45],
  width: [2, 10],
  depth: [2, 12],
  roomHeight: [2, 6],
  shift: [-3, 3],
  yaw: [-60, 60],
  angle: [-180, 180],
  intensity: [0.4, 3],
  warmth: [0, 1],
  shadow: [0, 0.7],
};

const SURFACES = ["floor", "back", "left", "right"];
const clamp = (value, [min, max]) => Math.min(max, Math.max(min, value));

function numbers(source, keys) {
  const result = {};
  keys.forEach(([key, limit]) => {
    const value = Number(source?.[key]);
    if (Number.isFinite(value)) result[key] = clamp(value, limit);
  });
  return result;
}

function parseItem(entry) {
  const ref = Math.round(Number(entry?.ref));
  if (!(ref >= 1)) return null;
  const scale = Number(entry.scale);
  const common = {
    ref,
    scale: Number.isFinite(scale) ? clamp(scale, [0.05, 20]) : 1,
  };
  const u = Number(entry.u);
  const v = Number(entry.v);
  if (
    SURFACES.includes(entry.surface) &&
    Number.isFinite(u) &&
    Number.isFinite(v)
  ) {
    const facing = Number(entry.facing);
    return {
      ...common,
      surface: entry.surface,
      u: clamp(u, [-0.2, 1.2]),
      v: clamp(v, [-0.2, 1.2]),
      facing: Number.isFinite(facing) ? facing : 0,
    };
  }
  const position = Array.isArray(entry.position)
    ? entry.position.map(Number)
    : [];
  if (position.length !== 3 || !position.every(Number.isFinite)) return null;
  const rotation = Number(entry.rotationY);
  return {
    ...common,
    position: position.map((value) => clamp(value, [-20, 20])),
    rotationY: Number.isFinite(rotation) ? rotation : 0,
  };
}

// Reads the JSON block from the AI answer and keeps only valid values inside the allowed ranges
export function parseSceneCode(text) {
  const fenced = String(text).match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] : String(text);
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("No encontré un código JSON.");
  let data;
  try {
    data = JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new Error("El código JSON no es válido.");
  }
  const scene = {
    camera: numbers(data.camera, [
      ["fov", LIMITS.fov],
      ["height", LIMITS.height],
      ["tilt", LIMITS.tilt],
    ]),
    room: numbers(data.room, [
      ["width", LIMITS.width],
      ["depth", LIMITS.depth],
      ["height", LIMITS.roomHeight],
      ["shift", LIMITS.shift],
      ["yaw", LIMITS.yaw],
    ]),
    light: numbers(data.light, [
      ["angle", LIMITS.angle],
      ["intensity", LIMITS.intensity],
      ["warmth", LIMITS.warmth],
      ["shadow", LIMITS.shadow],
    ]),
    items: (Array.isArray(data.items) ? data.items : [])
      .map(parseItem)
      .filter(Boolean),
  };
  const total =
    Object.keys(scene.camera).length +
    Object.keys(scene.room).length +
    Object.keys(scene.light).length +
    scene.items.length;
  if (!total) throw new Error("El código no trae ningún dato de la escena.");
  return scene;
}

function furnitureList(items) {
  if (!items.length)
    return 'No hay muebles en la escena. Devuelve "items": [].';
  return items
    .map(
      (item) =>
        `${item.ref}. ${item.name} (${item.category}), tamaño real ${item.size.join(" x ")} m (ancho x alto x fondo), ahora se ve con la base en u=${item.where.u}, v=${item.where.v}, giro ${item.rotationY}°, escala ${item.scale}`,
    )
    .join("\n");
}

function photoNote(photo) {
  if (!photo) return "Todavía no hay foto cargada en la app.";
  const shown = photo.visibleWidth < 0.99 || photo.visibleHeight < 0.99;
  const size = `La foto original mide ${photo.width} x ${photo.height} píxeles.`;
  return shown
    ? `${size} La app solo muestra su parte central (${Math.round(photo.visibleWidth * 100)}% del ancho y ${Math.round(photo.visibleHeight * 100)}% del alto) en una vista vertical 9:16. Marca siempre los puntos sobre la foto original.`
    : `${size} La app la muestra completa en una vista vertical 9:16.`;
}

function intro(mode) {
  if (mode === "adjust") {
    return `Ya apliqué una primera propuesta en Lumia. Te adjunto la foto original con cuadrícula y una captura de la escena actual, que muestra la caja de la habitación con líneas naranjas, los muebles y la misma cuadrícula. Compara las dos imágenes y corrige lo que no coincida. Devuelve el JSON completo corregido.`;
  }
  return `Te adjunto la foto de una habitación con una cuadrícula de coordenadas. La app Lumia usa esa foto como fondo dentro de una habitación 3D (una caja con suelo, techo y paredes) y coloca muebles 3D encima. Tu tarea es calibrar la cámara y la caja para que coincidan con la foto, y decir dónde se ve cada mueble en la foto.`;
}

// Builds the text the person pastes into the AI, with the photo attached
export function buildPrompt(state, mode = "initial") {
  const { camera, room, light, items, photo } = state;
  return `${intro(mode)}

COORDENADAS EN LA FOTO
La cuadrícula tiene líneas cada 0.1. "u" va de 0 a 1 de izquierda a derecha y "v" de 0 a 1 de arriba abajo. ${photoNote(photo)}
Tú no calculas coordenadas 3D de los muebles. Solo dices en qué punto de la foto está cada uno y la app hace el cálculo.

1. CALIBRACIÓN (cámara y caja)
Las aristas de la caja deben quedar sobre las esquinas reales de la foto: el zócalo del fondo, el encuentro con el techo y las esquinas de las paredes.
- camera.fov: ángulo vertical de la vista en grados. Un teléfono en vertical suele tener de 60 a 75 con la cámara principal y de 85 a 110 con el ultra gran angular (se nota por la deformación en los bordes).
- camera.height: altura de la cámara sobre el suelo en metros, normalmente de 1.1 a 1.6.
- camera.tilt: inclinación en grados. 0 es horizontal y negativo mira hacia abajo. Si el horizonte (la altura de los ojos) queda por encima del centro de la foto, la cámara mira hacia abajo.
- room.width y room.height: ancho y alto de la caja en metros. room.depth: distancia en metros desde el centro de la escena hasta la pared del fondo. La cámara está 5 m por delante del centro, así que la distancia real a la pared del fondo es depth + 5.
- room.shift: mueve la caja a la derecha (+) o a la izquierda (-). La cámara queda a width/2 - shift de la pared izquierda y a width/2 + shift de la pared derecha, así que úsalo cuando una pared lateral está pegada a la cámara.
- room.yaw: gira la caja alrededor de la cámara, de -60 a 60 grados, para fotos tomadas en diagonal. Con yaw positivo la pared del fondo se ve oblicua y se aleja hacia la derecha (su lado izquierdo queda más cerca). Con 0 la cámara mira la pared del fondo de frente.
- light: angle es de dónde viene la luz (0 desde la cámara, 90 desde la derecha, -90 desde la izquierda, 180 desde el fondo), a ser posible del lado de las ventanas. intensity va de 0.4 a 3 (menos de 1 en fotos oscuras), warmth de 0 (fría) a 1 (cálida) y shadow de 0 a 0.7.

2. MUEBLES
Para cada mueble de la lista indica:
- "surface": "floor" si está en el suelo, o "back", "left" o "right" si va colgado de esa pared (cuadros, espejos).
- "u" y "v": con "floor", el punto de la foto donde el centro de la base del mueble toca el suelo. Con una pared, el centro del cuadro sobre esa pared.
- "facing": hacia dónde mira el frente del mueble, en grados respecto a la habitación. 0 mira hacia la cámara (de cara al espectador), 90 hacia la pared derecha, -90 hacia la izquierda y 180 hacia la pared del fondo. Los muebles pegados a una pared miran al interior de la habitación: contra el fondo 0, contra la pared izquierda 90, contra la pared derecha -90.
- "scale": 1 casi siempre, entre 0.7 y 1.4.
La app dibuja cada mueble en su tamaño real. Si va a quedar demasiado grande o pequeño en la foto, el problema es la calibración, no la escala. Piensa en las medidas reales para no superponer muebles ni cerrar el paso, y pon el mobiliario donde tendría sentido en la habitación.

FORMATO DE RESPUESTA
Responde SOLO con un bloque de código JSON con esta estructura exacta. Incluye todos los muebles de la lista, con "ref" igual a su número. "notes" es opcional.
\`\`\`json
{
  "version": 2,
  "camera": { "fov": 70, "height": 1.4, "tilt": -5 },
  "room": { "width": 4, "depth": 3, "height": 2.6, "shift": 0, "yaw": 0 },
  "light": { "angle": 30, "intensity": 1, "warmth": 0.6, "shadow": 0.3 },
  "items": [
    { "ref": 1, "surface": "floor", "u": 0.62, "v": 0.74, "facing": 0, "scale": 1 },
    { "ref": 2, "surface": "back", "u": 0.6, "v": 0.33, "facing": 0, "scale": 1 }
  ],
  "notes": ""
}
\`\`\`
Rangos: fov ${LIMITS.fov.join(" a ")}, height ${LIMITS.height.join(" a ")}, tilt ${LIMITS.tilt.join(" a ")}, width ${LIMITS.width.join(" a ")}, depth ${LIMITS.depth.join(" a ")}, room.height ${LIMITS.roomHeight.join(" a ")}, shift ${LIMITS.shift.join(" a ")}, yaw ${LIMITS.yaw.join(" a ")}.

ESTADO ACTUAL DE LA ESCENA
Cámara: ${JSON.stringify(camera)}
Habitación: ${JSON.stringify(room)}
Luz: ${JSON.stringify(light)}

MUEBLES
${furnitureList(items)}
`;
}
