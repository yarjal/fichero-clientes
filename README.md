# Super Encebollados Luigi — Facturación

Página web para facturar desde la computadora o la tablet. Usa Firebase (Firestore + Authentication) y se publica en GitHub Pages. No hay que instalar nada.

## Qué tiene

- **Inicio:** ventas de hoy y del mes, IVA del mes y últimas facturas.
- **Facturas:** lista con filtros por estado, fechas y búsqueda. Desde "Ver" puedes imprimir la factura (RIDE), descargar el XML o anularla.
- **Nueva factura:** cliente o consumidor final (máximo $50), productos, descuentos, IVA 15% / 5% / 0%, forma de pago y numeración automática `001-001-000000001`.
- **Atención de hoy:** la lista diaria de siempre, ahora con un botón **Facturar**.
- **Reporte de ventas:** totales por rango de fechas, ventas por día, productos más vendidos y descarga en CSV (se abre en Excel).
- **Clientes**, **Productos** (precio al público con IVA) y **Datos del emisor** (RUC, razón social, RIMPE, ambiente).

Cada factura guarda su **clave de acceso de 49 dígitos** y su **XML en el formato del SRI (versión 1.1.0)**.

## Archivos

- `index.html`: las pantallas
- `style.css`: el diseño
- `app.js`: la lógica con Firebase
- `sri.js`: las reglas del SRI (clave de acceso, cálculo del IVA y XML)
- `firebase-config.js`: las claves de tu proyecto de Firebase
- `reglas-firestore.txt`: las reglas de seguridad que se pegan en Firebase

## Antes de usarla

1. En Firebase, entra a **Firestore Database → Reglas**, pega el contenido de `reglas-firestore.txt` y dale a **Publicar**.
2. En la app, entra a **Datos del emisor** y llena tus datos tal como aparecen en tu RUC.

## Estado de las facturas

Por ahora cada factura queda en estado **CREADA**: se guarda, se imprime y genera su XML, pero **todavía no se envía al SRI**. Mientras el ambiente esté en **Pruebas**, las facturas no tienen valor tributario.

Para la siguiente etapa (firmar y enviar al SRI y recibir la autorización) se necesita:

- una **firma electrónica** en archivo `.p12`, a nombre del dueño del RUC;
- tener activada la **facturación electrónica** en SRI en Línea, primero en ambiente de pruebas;
- un servidor pequeño (Firebase Cloud Functions) que firme el XML y lo envíe al SRI, porque el navegador no puede conectarse directo al SRI.
