# Poli Clima

El clima del campus del Politécnico Grancolombiano, en español y en lenguaje sencillo: temperatura actual, pronóstico por tramos del día y recomendaciones de qué llevar. Además, **guarda automáticamente un histórico** de las lecturas de la estación para análisis.

- La página lee los datos de la estación `POLITECNICO_CONSOLA1` (Davis WeatherLink).
- Un servidor Node.js actúa de intermediario y guarda el histórico en **PostgreSQL** (base principal) con **SQLite** como respaldo local; lo exporta en CSV o JSON. Sin PostgreSQL configurado funciona solo con SQLite, sin instalar nada.
- Los términos del proyecto (lectura, tramo, estación sin reportar…) están definidos en [GLOSSARY.md](GLOSSARY.md).

## Documentación

| Documento | Para quién | Contenido |
|---|---|---|
| Este README | Todos | Qué es, cómo arrancarlo, configuración, accesos, rutas y cómo descargar el histórico |
| [docs/DESPLIEGUE.md](docs/DESPLIEGUE.md) | Quien instala | Manual paso a paso para instalarlo en otro equipo (Windows, servicio, Linux, Docker), trasladar los datos y comprobar que quedó funcionando |
| [docs/OPERACION.md](docs/OPERACION.md) | Administrador técnico | HTTPS, accesos, PostgreSQL, respaldos, monitoreo, eventos del log y qué hacer cuando algo falla |
| [docs/BASE_DE_DATOS.md](docs/BASE_DE_DATOS.md) | Analista, desarrollador | Esquema y diccionario de datos, unidades, cómo se guarda y sincroniza, consultas SQL de ejemplo y cómo cambiar el esquema |
| [docs/CODIGO.md](docs/CODIGO.md) | Desarrollador | Arquitectura, arranque, recorrido de una petición, referencia de cada función y cómo extender el código |
| [GLOSSARY.md](GLOSSARY.md) | Todos | Vocabulario del proyecto |

## Requisitos

- **Node.js 22.13 o superior** (usa `node:sqlite`, integrado). Con una versión anterior el servidor se niega a arrancar y lo explica en el log.
- Salida a Internet hacia `www.weatherlink.com` (HTTPS) y, si se usa el relleno con la API v2, hacia `api.weatherlink.com`.

> Con `nvm`, el archivo `.nvmrc` indica la versión recomendada: `nvm use`.

## PostgreSQL (base principal) y SQLite (respaldo)

Con `DATABASE_URL` en `.env`, PostgreSQL es la base principal: el histórico, el resumen y las descargas salen de ahí. SQLite (`data/poli-clima.db`) queda como **respaldo local**:

- **Cada lectura se guarda en las dos.**
- **Si PostgreSQL no responde** (apagado, red caída), el servidor sigue guardando y mostrando el histórico desde SQLite, y reintenta conectarse cada minuto (`PG_RETRY_MS`).
- **Cuando PostgreSQL vuelve**, se le copia automáticamente todo lo que se guardó mientras estuvo caído. La primera vez que se conecta, recibe también todo el histórico anterior de SQLite.
- Las respuestas del histórico llevan la cabecera `X-Fuente-Datos: postgresql` o `sqlite`, y `/api/status` informa cuál está en uso (`database.principal`) y si PostgreSQL está sano.

Puesta en marcha (una vez):

1. `npm install` (instala el controlador `pg`; es la única dependencia y solo se usa si hay `DATABASE_URL`). **`iniciar.cmd` y `npm start` lo hacen solos** la primera vez y lo omiten si ya está instalado.
2. Crear en PostgreSQL una base y un **usuario propio de la aplicación** (no el superusuario `postgres`):
   ```sql
   CREATE ROLE poli_clima LOGIN PASSWORD 'una-clave-larga';
   CREATE DATABASE policlima OWNER poli_clima ENCODING 'UTF8';
   ```
3. En `.env`: `DATABASE_URL=postgresql://poli_clima:una-clave-larga@localhost:5432/policlima`. Las tablas y la vista `v_lecturas_bogota` se crean solas al arrancar.

Si falta `npm install`, el servidor no arranca y lo dice (el lanzador también). Sin `DATABASE_URL`, todo funciona como antes, solo con SQLite y sin instalar nada.

## Arrancar

**En Windows, lo más simple:** doble clic en `iniciar.cmd`. Busca solo un Node.js compatible (aunque el predeterminado de la computadora sea más viejo), arranca el servidor, abre la página en el navegador y, si algo falla, deja la ventana abierta con el mensaje en lugar de cerrarla. Lo mismo hace `npm start` en cualquier sistema. Desde PowerShell, el archivo se invoca con `.\iniciar.cmd`.

```bash
npm start                            # lanzador: elige el Node adecuado y abre http://localhost:8080
node server.mjs                      # directo (requiere Node 22.13+; así se ejecuta en servidores)
node --env-file=.env server.mjs      # con configuración en un archivo .env (copiar de .env.example)
```

> **Puerto ocupado.** El lanzador lo resuelve solo: si en el puerto 8080 ya está Poli Clima, abre esa copia en el navegador; si lo usa otro programa, prueba con el 8081, 8082… Para fijar un puerto, ponga `PORT=8081` en el archivo `.env` (entonces ya no busca otro).

> Si `node server.mjs` se cierra al instante, casi seguro el `node` predeterminado es anterior a 22.13: el servidor lo dice en una línea `"level":"fatal"`. Use `iniciar.cmd`, `npm start` o `nvm use 24`.

El servidor empieza a guardar lecturas de inmediato (cada 5 minutos) aunque nadie abra la página. Al editar `index.html` hay que **reiniciar** el servidor: la página se lee una sola vez al arrancar (para calcular el hash de su script en la política de seguridad).

Para dejarlo corriendo 24/7 (servicio, Docker, HTTPS, respaldos) vea [docs/OPERACION.md](docs/OPERACION.md).

## Configuración

Todo es opcional y se define con variables de entorno o en `.env`. **Si un valor es inválido, el servidor no arranca** y dice cuáles y por qué. Lista completa y comentada en [.env.example](.env.example). Las más usadas:

| Variable | Por defecto | Para qué |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Dónde escucha |
| `STATION_ID` | la estación del Politécnico | Identificador de 32 caracteres de la estación en WeatherLink |
| `COLLECT_INTERVAL_MS` | `300000` (5 min) | Cada cuánto se guarda una lectura (mínimo 1 min) |
| `DATABASE_URL` | (sin definir = solo SQLite) | PostgreSQL como base principal: `postgresql://usuario:clave@servidor:5432/base` |
| `PG_RETRY_MS` | `60000` | Cada cuánto reintentar la conexión si PostgreSQL no responde |
| `WEATHERLINK_API_KEY` / `WEATHERLINK_API_SECRET` | (sin definir = sin relleno) | Credenciales de la API oficial v2: rellenan huecos del histórico desde el archivo de la estación. Nunca se suben al repositorio |
| `WEATHERLINK_API_MAX_PER_HOUR` / `WEATHERLINK_BACKFILL_DAYS` | `120` / `30` | Tope propio de llamadas por hora y días que se revisan |
| `DB_FILE` | `data/poli-clima.db` | Archivo SQLite (respaldo local; base única si no hay PostgreSQL) |
| `DB_ENABLED` | `true` | `false` desactiva histórico y recolector |
| `TRUST_PROXY` | `false` | `true` **solo** si hay un proxy inverso delante (ver operación) |
| `LOG_FILE` | (consola) | Además de la consola, escribe los logs en un archivo |
| `ANALYST_PASSWORD_HASH` / `ADMIN_PASSWORD_HASH` | (sin definir = **cerrado**) | Huella de la contraseña del analista / del administrador. Se crean con `npm run crear-clave` |
| `ANALYST_USER` / `ADMIN_USER` | `analista` / `admin` | Nombres de usuario de cada rol (deben ser distintos) |
| `AUTH_FAIL_MAX` / `AUTH_FAIL_WINDOW_MS` | `10` / `300000` | Intentos fallidos por IP antes de bloquearla durante la ventana (5 min) |
| `SESSION_TTL_MS` | `28800000` (8 h) | Cuánto dura una sesión iniciada desde la página antes de caducar |

## Quién puede ver qué

| Quién | Qué ve | ¿Necesita clave? |
|---|---|---|
| **Comunidad** (estudiantes, docentes, administrativos, visitantes) | La página: clima actual, pronóstico por tramos y recomendaciones | No |
| **Analista de datos** | Además, el histórico guardado y su descarga en CSV/JSON | Sí: usuario y contraseña |
| **Administrador técnico** | Lo del analista, más la salud del servicio (`/api/status`) | Sí: usuario y contraseña |

**Sin contraseñas configuradas, el histórico y `/api/status` quedan cerrados para todos** (responden 403): un olvido de configuración nunca los deja abiertos. Para abrirlos:

```bash
npm run crear-clave -- analista          # crea el acceso del analista
npm run crear-clave -- administrador     # crea el del administrador
```

El comando genera una contraseña aleatoria, **la muestra una sola vez** y guarda solo su huella (hash scrypt) en `.env`. Si se pierde, se ejecuta de nuevo y reemplaza la anterior. Después hay que reiniciar el servidor.

Para una demostración también se puede elegir la contraseña: `npm run crear-clave -- analista --clave <texto>` (mínimo 8 caracteres; queda en el historial de la terminal). Para producción, use la generada al azar.

Cómo funciona el acceso:

- **En la página:** la sección **Analistas** (enlace en el encabezado) tiene su propio formulario de usuario y contraseña, y al entrar muestra el botón **Cerrar sesión**. La comunidad nunca ve una ventana de clave del navegador.
- **Con herramientas** (Excel, Power BI, Python, `curl`): usuario y contraseña directos (autenticación HTTP básica), sin sesión.
- **Úselo siempre detrás de HTTPS** en producción: con HTTP sencillo la contraseña viaja sin cifrar (ver [docs/OPERACION.md](docs/OPERACION.md)).
- Tras 10 intentos fallidos desde una IP (configurable), esa IP queda bloqueada 5 minutos, incluso si acierta la contraseña. Pedir sin credenciales no cuenta como intento.
- **Cerrar sesión de verdad.** La página inicia una sesión propia (una cookie aleatoria protegida: `HttpOnly`, `SameSite=Strict`, y `Secure` detrás de HTTPS). Al pulsar **Cerrar sesión** el servidor la destruye: aunque alguien hubiera copiado la cookie, deja de servir. También caduca sola a las 8 horas y se cierra si se reinicia el servidor. (Con HTTP básica solo, esto no era posible: el navegador recuerda la clave y la página no puede borrarla.)
- Los intentos fallidos, bloqueos, entradas y salidas quedan en los logs (`auth_failed`, `auth_blocked`, `auth_forbidden`, `auth_login`, `auth_logout`), **nunca** con la contraseña ni la cookie.

## Rutas

| Ruta | Quién | Qué entrega |
|---|---|---|
| `GET /` (también `/index.html`) | Comunidad | La página |
| `GET /api/weather` | Comunidad | Lectura actual y pronóstico del día (JSON de WeatherLink, validado). Memoria de 60 s; si WeatherLink falla, sirve el último dato bueno hasta 30 min (`X-Cache: STALE`) y luego responde 502 |
| `GET /healthz` | Comunidad (monitoreo) | `{"status":"ok"}` si el proceso vive. Sin límite de tasas ni clave, para que el monitoreo y los balanceadores no se bloqueen |
| `GET /api/sesion`, `/api/acceso`, `/api/salir` | La página | Saber si hay sesión (público, siempre 200), iniciarla y cerrarla. Las dos últimas solo aceptan peticiones que la propia página marca (`X-Requested-With`) |
| `GET /api/historico` | Analista, administrador | Histórico guardado, en CSV (para Excel) o JSON |
| `GET /api/historico/resumen` | Analista, administrador | Cuántas lecturas y pronósticos hay, primera y última |
| `GET /api/status` | Administrador | Salud: `ok`, `degraded` (estación sin reportar, WeatherLink fallando con dato guardado, PostgreSQL caído o sensores sin dato), `down` (503, sin ningún dato), antigüedad del dato, errores y uso de la base |

Solo se aceptan `GET` y `HEAD`; cualquier otro método recibe 405. Límite por IP: 30 solicitudes por minuto a la API y 120 en total (429 con `Retry-After`).

### Descargar el histórico

```
/api/historico?tipo=lecturas&desde=2026-11-01&hasta=2026-11-10&formato=csv
```

| Parámetro | Valores | Notas |
|---|---|---|
| `tipo` | `lecturas` (por defecto) · `pronosticos` | Los pronósticos se guardan por versiones: sirven para comparar lo pronosticado con lo ocurrido |
| `desde`, `hasta` | `AAAA-MM-DD` | Días de **Bogotá**. Por defecto, hoy. Máximo 31 días por consulta |
| `formato` | `csv` (por defecto) · `json` | El CSV lleva BOM UTF-8: Excel muestra bien las tildes. El JSON de lecturas incluye además `fuente` (`embebible` o `api_v2`) |

Requiere identificarse como analista o administrador. El histórico **empieza el día en que se activó el recolector**: la página embebible de WeatherLink solo entrega el momento actual. Si se configuran `WEATHERLINK_API_KEY` y `WEATHERLINK_API_SECRET`, el **relleno** recupera además, del archivo de la estación (registros cada 15 min), las lecturas que faltan en los últimos `WEATHERLINK_BACKFILL_DAYS` días (30 por defecto), incluidos días anteriores al recolector; ver [docs/OPERACION.md](docs/OPERACION.md), sección 3d.

### Analizarlo

- **Desde la propia página:** el botón **Iniciar sesión** (esquina superior derecha) da acceso al histórico: cuántas lecturas hay, una gráfica de las últimas 24 horas (la línea se corta tras más de 10 minutos sin temperatura, o 15 entre datos recuperados del archivo; una leyenda lo explica), las últimas lecturas y botones para descargar el CSV.
- **Excel:** Datos → *Obtener datos → Desde la web* y pegue la URL del CSV; cuando pida credenciales, elija **Básica** con el usuario y la contraseña del analista. **Power BI:** *Obtener datos → Web*, igual.
- **Python:**
  ```python
  import io, requests, pandas as pd
  url = "http://localhost:8080/api/historico?tipo=lecturas&desde=2026-11-01&hasta=2026-11-10"
  r = requests.get(url, auth=("analista", "<contraseña>"))
  df = pd.read_csv(io.StringIO(r.content.decode("utf-8-sig")), parse_dates=["hora_bogota"])
  ```
- **SQL directo:** en PostgreSQL (base `policlima`) o en el respaldo `data/poli-clima.db`, consulte la vista `v_lecturas_bogota`, con hora de Bogotá y viento en km/h. Tablas: `lecturas`, `pronosticos`. Diccionario de datos y consultas de ejemplo en [docs/BASE_DE_DATOS.md](docs/BASE_DE_DATOS.md). Para Power BI o Excel conviene conectarse a PostgreSQL con un usuario de **solo lectura**.

## Pruebas

```bash
npm test
```

Se ejecutan con el ejecutor integrado de Node (`node --test`), sin dependencias. Arrancan `server.mjs` como caja negra contra un WeatherLink falso en localhost y verifican lo que ve un cliente o un operador: datos, errores, límites, estado, histórico, quién puede ver qué y validación de la configuración. Una de las pruebas espera 10 s a que expire la memoria; el conjunto completo tarda unos 18 s (163 pruebas). Las de PostgreSQL usan la base de prueba `policlima_test` (o `TEST_DATABASE_URL`) y se omiten si no hay PostgreSQL.

## Limitaciones conocidas

- Depende de la nube de WeatherLink y de que la estación esté encendida y conectada. Si lleva más de 30 min sin reportar, la página lo advierte.
- Si la estación reporta pero algunos sensores exteriores llegan vacíos (lectura parcial), la página dice cuáles no reportan y desde cuándo y, si falta la temperatura, muestra la última medida en lugar de dejarla en blanco. El log registra `station_sensors_missing` y, al volver, `station_sensors_ok`.
- El clima del momento y el pronóstico salen del endpoint de la página pública embebible de la estación. La API oficial WeatherLink v2 (clave y secreto, suscripción Pro) se usa solo, si se configura, para rellenar huecos del histórico; no entrega pronóstico.
- El pronóstico viene del proveedor de WeatherLink; esta aplicación no genera pronósticos propios.
- PostgreSQL es la base principal cuando está configurado; SQLite sigue siendo el respaldo local y la base única de las instalaciones sin PostgreSQL.
- El control de tasas vive en memoria: se reinicia con el servidor.
- `node:sqlite` aún se marca como experimental en Node; el servidor silencia ese aviso para no romper los logs JSON.
