# Lumia

Editor web para amueblar la foto de una habitación vacía con muebles 3D, animar la aparición de cada pieza y grabar el resultado en video.

## Uso

1. Elegir la foto de la habitación.
2. Ajustar cámara y habitación hasta que las líneas naranjas coincidan con las esquinas del cuarto.
3. Añadir muebles, moverlos, girarlos y escalarlos.
4. Elegir la animación de los muebles y el movimiento del entorno.
5. Reproducir, o reproducir y grabar para descargar el video en MP4 o WebM.

En Proyecto, la opción de posicionar con IA copia un prompt con los datos de la escena. La IA responde con un código JSON que se pega y se aplica para ajustar cámara, habitación, luz y muebles.

## Modelos

- Origen por defecto: repo de modelos. Con la opción de carpeta local, en Proyecto se elige la carpeta con los archivos `.glb`.
- Repo de modelos: la constante `MODELS_BASE_URL` en `js/sources.js` apunta al repo con `models.json`, `models/` y `thumbs/`.
- Carpeta local: en Chrome o Edge se elige una carpeta con archivos `.glb` y se recuerda entre sesiones.

## Créditos

Los modelos de Amazon Berkeley Objects usan la licencia CC BY 4.0 y exigen atribución. La pantalla de créditos de la app y el botón de copiar créditos cubren ese requisito.
