# Falsete

App web para cantar en vivo con autotune, armonías y efectos. Corre en el navegador del celular o la compu, se instala como app y funciona sin conexión. El audio se procesa en tu dispositivo y no se sube a ningún lado, salvo que elijas transmitir en vivo.

## Probarla

Necesitás Node 20 o más nuevo. No hay nada que instalar ni compilar.

```bash
npm start
```

Abrí `http://localhost:5173`, ponete auriculares **con cable** y tocá **Cantar**. Si no tenés micrófono a mano, "Probar con una voz de muestra" usa una voz sintética desafinada a propósito.

## Qué hace

- **Autotune en tiempo real**: velocidad (de instantánea a natural), cuánto corrige, tonalidad, escala y notas permitidas una por una.
- **12 estilos** listos (trap, hit, natural, perreo, coro, vocoder, demonio, ardilla, etc.) y los tuyos, que quedan guardados.
- **8 pads en vivo** para tirar eco, repetir, meter coro o cambiar la voz mientras cantás. Se mantienen apretados o quedan fijos.
- **Efectos**: tono y timbre por separado, armonías, doblaje, vocoder, compresor, saturación, eco sincronizado al tempo y reverb.
- **Beats incluidos**: trap, reguetón, cumbia, balada o sólo pulso. Se arman en el momento, en la tonalidad y el tempo que elijas.
- **Tu beat**: cargás un MP3, WAV o M4A, detecta la tonalidad y el tempo, y queda guardado para la próxima. Cantás encima en tiempo real.
- **Grabar**: cuenta cuatro antes de arrancar para que entres a tiempo (se puede apagar).
- **Canales**: sobre una toma podés grabar hasta 3 voces más, cada una con su estilo, su volumen y la opción de quitarla.
- **Tomas**: voz y beat se guardan por separado y se nivelan solos, aunque el micrófono sea bajito; ajustás el volumen de cada una y la sincronía después, y exportás MP3, WAV o sólo la voz. Si la página se cierra grabando, al volver se recupera lo que habías cantado.
- **Transmitir en vivo**: mandás un link y otra persona te escucha mientras cantás, con unos segundos de demora y sin cuenta. El audio viaja cifrado por dos servidores MQTT públicos y gratuitos (EMQX y HiveMQ); la clave va sólo en el link. Dentro de Claude usa la sala del artifact, y ahí sí hace falta invitación.
- **Letra**: la pegás en su pestaña y la leés mientras cantás.

### Teclado

| Tecla | Acción |
|---|---|
| `1` a `8` | Pads |
| `R` | Grabar / parar |
| `M` | Oírme sí / no |
| `Espacio` | Beat: play / pausa |

## Publicarla

Son archivos estáticos: subí la carpeta a cualquier hosting. Tiene que ser **HTTPS**, porque los navegadores sólo dan acceso al micrófono en páginas seguras (o en `localhost`).

## Límites que conviene saber

- Con el micrófono abierto, muchos celulares bajan el volumen de todo. Por eso al escuchar una toma la app suelta el micrófono; grabar lo vuelve a prender.
- **Los auriculares Bluetooth suman mucha demora** (típicamente entre 100 y 300 ms) y la app no puede evitarlo. Para cantar en vivo, cable.
- El motor de voz agrega unos 10 ms. El resto de la demora depende del dispositivo y del navegador; la app muestra la estimación arriba a la izquierda.
- Sin auriculares, el micrófono toma el parlante y acopla. Si se acopla, la app apaga "Oírme" sola; si vas a grabar así, apagalo vos antes.
- La detección de tonalidad puede confundir una mayor con su relativa menor. Las dos usan las mismas notas, así que el autotune suena igual.
- Las tomas se guardan en el navegador. Si borrás los datos del sitio, se borran: exportá las que te importen.

## Cómo está armada

```
index.html, css/     Interfaz
js/app.js            Estado, controles, pads, base y tomas
js/engine.js         Grafo de Web Audio: micrófono, efectos, monitor, grabación
js/stage.js          Dibujo de la afinación en vivo
js/presets.js        Estilos y pads (para agregar uno, se edita acá)
js/beats.js          Beats incluidos (se sintetizan, no hay archivos de audio)
js/analysis.js       Detección de tonalidad y tempo
js/cast.js           Transmisión en vivo: codifica, manda y empalma del otro lado
js/worker.js         Corre el análisis y las bases en otro hilo
js/takes.js          Tomas: almacenamiento, mezcla y exportación
audio/voice-engine.js  Motor de voz (AudioWorklet)
audio/recorder.js    Grabador (AudioWorklet)
vendor/              Codificador MP3
```

El motor detecta la nota con YIN, elige la nota permitida más cercana y corre la voz hasta ahí con TD-PSOLA, que mueve el tono sin cambiar el timbre. Las armonías salen del mismo análisis, cada una con su propia nota de la escala.

## Tests

```bash
npm test
```

Miden el motor de verdad: precisión del detector, que la salida quede en la nota correcta, que las notas prohibidas no suenen, niveles, la detección de tonalidad y tempo, que las bases incluidas estén en tono, a tempo y sin salto al repetirse, y que la grabación arranque en el momento justo.

## Licencias de terceros

`vendor/lamejs.iife.js` es [@breezystack/lamejs](https://www.npmjs.com/package/@breezystack/lamejs) 1.2.7, LGPL-3.0 (ver `vendor/lamejs.LICENSE`).
