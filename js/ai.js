export const LIMITS = {
  fov: [30, 120],
  height: [0.3, 3],
  tilt: [-45, 45],
  width: [2, 10],
  depth: [2, 12],
  roomHeight: [2, 6],
  shift: [-3, 3],
  angle: [-180, 180],
  intensity: [0.4, 3],
  warmth: [0, 1],
  shadow: [0, 0.7],
};

const clamp = (value, [min, max]) => Math.min(max, Math.max(min, value));

function numbers(source, keys) {
  const result = {};
  keys.forEach(([key, limit]) => {
    const value = Number(source?.[key]);
    if (Number.isFinite(value)) result[key] = clamp(value, limit);
  });
  return result;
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
    ]),
    light: numbers(data.light, [
      ["angle", LIMITS.angle],
      ["intensity", LIMITS.intensity],
      ["warmth", LIMITS.warmth],
      ["shadow", LIMITS.shadow],
    ]),
    items: [],
  };
  (Array.isArray(data.items) ? data.items : []).forEach((entry) => {
    const ref = Math.round(Number(entry?.ref));
    const position = Array.isArray(entry?.position)
      ? entry.position.map(Number)
      : [];
    if (
      !(ref >= 1) ||
      position.length !== 3 ||
      !position.every(Number.isFinite)
    )
      return;
    const rotation = Number(entry.rotationY);
    const scale = Number(entry.scale);
    scene.items.push({
      ref,
      position: position.map((v) => clamp(v, [-20, 20])),
      rotationY: Number.isFinite(rotation) ? rotation : 0,
      scale: Number.isFinite(scale) ? clamp(scale, [0.05, 20]) : 1,
    });
  });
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
        `${item.ref}. ${item.name} (${item.category}), tamaño real ${item.size.join(" x ")} m (ancho x alto x fondo), posición actual [${item.position.join(", ")}], giro actual ${item.rotationY}°, escala ${item.scale}`,
    )
    .join("\n");
}

// Builds the text the person pastes into the AI together with the room photo
export function buildPrompt(state) {
  const { camera, room, light, items } = state;
  return `Eres un experto en composición de escenas 3D y fotografía de interiores. Te adjunto la foto de una habitación. La app Lumia usa esa foto como fondo dentro de una habitación 3D (una caja con suelo, techo y paredes) y coloca muebles 3D encima. Tu tarea es calcular los parámetros de la cámara, de la habitación y de la luz para que la caja coincida con las esquinas reales de la foto, y la posición, el giro y el tamaño de cada mueble para que la escena se vea natural y bien amueblada.

SISTEMA DE COORDENADAS (todo en metros)
- El origen está en el suelo. X crece hacia la derecha, Y hacia arriba y Z hacia la cámara.
- La cámara está en (0, altura, 5) y mira hacia -Z. "fov" es el ángulo vertical en grados. "tilt" es la inclinación en grados: negativa mira hacia abajo y positiva hacia arriba.
- La imagen es vertical 9:16. Con tanV = tan(fov/2) y tanH = tanV * 0.5625, un punto (x, y, z) se ve en la posición normalizada: relativo r = (x, y - altura, z - 5); profundidad = r.y * sen(tilt) + (5 - z) * cos(tilt); vertical = r.y * cos(tilt) + r.z * sen(tilt); ndc_x = x / (profundidad * tanH); ndc_y = vertical / (profundidad * tanV). En píxeles: u = (ndc_x + 1) / 2 * ancho de la imagen, v = (1 - ndc_y) / 2 * alto de la imagen.
- La habitación es una caja: suelo en y = 0, techo en y = alto, pared del fondo en z = -fondo, pared izquierda en x = desplazamiento - ancho/2 y pared derecha en x = desplazamiento + ancho/2. La cámara está siempre dentro, en x = 0, así que |desplazamiento| debe ser menor que ancho/2 - 0.3.
- La posición de un mueble es el punto central de su base (su parte más baja). En el suelo, y = 0. En un cuadro o un espejo de pared, y es la altura del borde inferior.
- "rotationY" gira el mueble en grados alrededor de la vertical: 0 = el frente mira a +Z (hacia la cámara), 90 = mira a +X (derecha), -90 = mira a -X (izquierda), 180 = mira a la pared del fondo.
- "scale" multiplica el tamaño real del modelo. 1 es el tamaño real. Cámbialo solo si algo se ve desproporcionado y mantenlo entre 0.7 y 1.4.

CÓMO CALCULAR
1. Cámara: busca el horizonte y las líneas de fuga. Un teléfono en vertical suele tener fov de 60 a 75 con la cámara principal y de 85 a 110 con el ultra gran angular (se nota por la deformación en los bordes). La altura de la cámara suele estar entre 1.1 y 1.6 m. Si el horizonte (la altura de la cámara sobre las paredes) queda por encima del centro de la imagen, el tilt es negativo; si queda por debajo, es positivo.
2. Habitación: ajusta ancho, fondo, alto y desplazamiento hasta que las aristas de la caja coincidan con las esquinas reales de la foto: el encuentro de la pared del fondo con el suelo (zócalo), con el techo y con las paredes laterales. Si una pared lateral está muy cerca de la cámara, el desplazamiento debe acercarla.
3. Luz: "angle" es de dónde viene el sol: la luz sale de la posición (sen(angle) * 6, 6, cos(angle) * 6), así que 0 viene desde la cámara, 90 desde la derecha, -90 desde la izquierda y 180 desde la pared del fondo. Colócala del lado de las ventanas de la foto. "intensity" va de 0.4 a 3 (1 es normal, menos en fotos oscuras). "warmth" va de 0 (fría) a 1 (cálida). "shadow" va de 0 a 0.7.
4. Muebles: apóyalos en el suelo (y = 0), salvo cuadros y objetos de pared. Ponlos contra las paredes sin atravesarlas, usando la mitad de su fondo o de su ancho. La cama con el cabecero contra la pared, el sofá mirando al centro, la alfombra bajo la mesa de centro. Deja pasillos de al menos 0.8 m, no los superpongas y compruébalos con la fórmula de proyección para que se vean dentro del encuadre de la foto y no tapados por otros muebles. Un cuadro en la pared del fondo lleva z = -fondo + 0.02 y rotationY = 0, con el centro a 1.4 o 1.7 m de altura. En la pared izquierda lleva x = desplazamiento - ancho/2 + 0.02 y rotationY = 90. En la pared derecha lleva x = desplazamiento + ancho/2 - 0.02 y rotationY = -90.

FORMATO DE RESPUESTA
Responde SOLO con un bloque de código JSON con esta estructura exacta. Incluye todos los muebles de la lista, con "ref" igual a su número. "notes" es opcional, máximo 200 caracteres.
\`\`\`json
{
  "version": 1,
  "camera": { "fov": 70, "height": 1.4, "tilt": -5 },
  "room": { "width": 4, "depth": 3, "height": 2.6, "shift": 0 },
  "light": { "angle": 30, "intensity": 1, "warmth": 0.6, "shadow": 0.3 },
  "items": [{ "ref": 1, "position": [0, 0, -1], "rotationY": 0, "scale": 1 }],
  "notes": ""
}
\`\`\`
Rangos permitidos: fov ${LIMITS.fov.join(" a ")}, height ${LIMITS.height.join(" a ")}, tilt ${LIMITS.tilt.join(" a ")}, width ${LIMITS.width.join(" a ")}, depth ${LIMITS.depth.join(" a ")}, room.height ${LIMITS.roomHeight.join(" a ")}, shift ${LIMITS.shift.join(" a ")}, angle ${LIMITS.angle.join(" a ")}, intensity ${LIMITS.intensity.join(" a ")}, warmth ${LIMITS.warmth.join(" a ")}, shadow ${LIMITS.shadow.join(" a ")}.

ESTADO ACTUAL DE LA ESCENA (úsalo como punto de partida)
Cámara: ${JSON.stringify(camera)}
Habitación: ${JSON.stringify(room)}
Luz: ${JSON.stringify(light)}

MUEBLES
${furnitureList(items)}
`;
}
