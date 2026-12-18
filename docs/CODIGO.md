# Código de Poli Clima

Cómo está organizado el código, qué hace cada función y cómo extenderlo. Para usar la aplicación: [README](../README.md). Para el esquema de la base: [BASE_DE_DATOS.md](BASE_DE_DATOS.md). Vocabulario: [GLOSSARY.md](../GLOSSARY.md).

## 1. Principios

- **Sin framework y casi sin dependencias.** Servidor con `node:http`; SQLite con el módulo integrado `node:sqlite`; la única dependencia es `pg`, y solo se carga si hay `DATABASE_URL`. La página es HTML, CSS y JavaScript sin librerías.
- **Falla rápido al arrancar, nunca en funcionamiento.** La configuración inválida detiene el proceso con un mensaje claro. Ya en marcha, un fallo de WeatherLink o de una base se registra y la página sigue funcionando.
- **Cerrado por defecto.** Lo restringido (histórico, `/api/status`) responde 403 si no hay contraseñas configuradas.
- **Todo lo que pasa queda en el log**, una línea JSON por evento, nunca con contraseñas ni cookies.
- **Lo que ve el usuario va en hora de Bogotá; lo que se guarda, en UTC.**

## 2. Mapa de archivos

| Archivo | Qué es |
|---|---|
| `server.mjs` | Servidor completo: configuración, logs, bases de datos, proxy a WeatherLink, control de tasas, accesos, rutas HTTP, recolector y apagado. |
| `postgres.mjs` | Almacén PostgreSQL: esquema y consultas. Lo importa `server.mjs`; **es obligatorio en cualquier despliegue**, aunque no se use PostgreSQL. |
| `weatherlink-api.mjs` | Cliente de la API oficial WeatherLink v2 para rellenar huecos del histórico, con presupuesto de llamadas y retroceso. Lo importa `server.mjs`; obligatorio aunque no se configure la API. |
| `index.html` | La página: HTML, estilos y un único `<script>` en línea con toda la lógica del navegador. |
| `scripts/iniciar.mjs` | Lanzador (`npm start`, `iniciar.cmd`): busca un Node 22.13+, instala dependencias si faltan, resuelve el puerto ocupado y abre el navegador. |
| `scripts/crear-clave.mjs` | Crea la contraseña de un rol y guarda su hash en `.env` (`npm run crear-clave`). |
| `scripts/backup.mjs` | Respaldo consistente de SQLite con rotación (`npm run backup`). |
| `iniciar.cmd` | Doble clic en Windows: llama a `scripts/iniciar.mjs` y deja la ventana abierta si hay error. |
| `test/*.test.mjs` | Pruebas de caja negra (`npm test`). `helpers.mjs` arranca el servidor y un WeatherLink falso. |
| `deploy/` | Plantillas: servicio systemd, configuración de ejemplo para Linux y proxy Nginx. |
| `Dockerfile`, `docker-compose.yml` | Imagen y despliegue con Docker. |
| `.env.example` | Todas las variables de configuración, comentadas. |
| `data/` | Base SQLite (no se sube al repositorio). |

## 3. Arquitectura

```mermaid
flowchart LR
    subgraph Campus
        EST[Estación<br/>POLITECNICO_CONSOLA1]
    end
    WL[(WeatherLink<br/>nube de Davis)]
    subgraph Servidor["server.mjs (Node.js)"]
        REC[Recolector<br/>cada 5 min]
        WX["weather()<br/>memoria 60 s + una consulta en vuelo"]
        RUT[Rutas HTTP<br/>límites, accesos, logs]
        PER["persist()"]
    end
    SQ[(SQLite<br/>respaldo local)]
    PG[(PostgreSQL<br/>base principal)]
    NAV[Navegador<br/>index.html]
    HER[Excel · Power BI · Python]

    EST -->|sube lecturas| WL
    REC --> WX
    RUT -->|/api/weather| WX
    WX -->|HTTPS| WL
    WX --> PER
    PER --> SQ
    PER --> PG
    SQ -.->|sincroniza al volver| PG
    NAV -->|/, /api/weather, /api/sesion…| RUT
    HER -->|/api/historico| RUT
    RUT -->|histórico| PG
    RUT -.->|si PostgreSQL cae| SQ
```

### Arranque (`node server.mjs`)

En este orden, de arriba abajo en el archivo:

1. Silencia el aviso "experimental" de `node:sqlite` (rompería el formato JSON de los logs).
2. `loadConfig(process.env)` valida todas las variables. Si hay errores: un log `config_invalid` por cada uno, `startup_aborted` y salida con código 1.
3. Abre `LOG_FILE` si está configurado.
4. Si `DB_ENABLED`: importa `node:sqlite`, crea la carpeta y el archivo, aplica `SCHEMA`, migra las bases de la versión 1 (agrega `lecturas.fuente`; log `db_migrada`), deja `schema_version = 2` y prepara las consultas (`stmt`). Log `db_ready`.
5. Si hay `DATABASE_URL`: `createPgStore()` (falla si no se hizo `npm install`) y encola la conexión y sincronización inicial (`pgConnectAndSync("arranque")`) más un reintento periódico.
6. Lee `index.html` y calcula el hash SHA-256 de su script para la política de seguridad (CSP). **Por eso hay que reiniciar después de editar la página.**
7. Crea los limitadores de tasa e intentos fallidos, y el servidor HTTP con sus límites de conexión.
8. `listen()`. Al quedar escuchando: log `server_started`, aviso `auth_not_configured` si no hay contraseñas, y `startCollector()`. Si hay credenciales de la API v2 y base SQLite, programa `relleno()` 3 s después y cada `WEATHERLINK_BACKFILL_INTERVAL_MS`.

### Recorrido de una petición

```mermaid
flowchart TD
    A[Petición] --> B{GET o HEAD?}
    B -- no --> X405[405]
    B -- sí --> C{URL válida y < 2 KB?}
    C -- no --> X400[400 / 414]
    C -- sí --> D{/healthz?}
    D -- sí --> OK1[200, sin límites]
    D -- no --> E{límite general por IP<br/>120/min}
    E -- excedido --> X429[429 + Retry-After]
    E -- ok --> F{/api/sesion, /api/acceso,<br/>/api/salir?}
    F -- sí --> S[sesiones]
    F -- no --> G{ruta restringida?<br/>tabla ACCESO}
    G -- sí --> H["guard(): sesión o Basic,<br/>bloqueo por intentos, rol"]
    H -- rechaza --> X401[401 / 403 / 429]
    H -- permite --> I
    G -- no --> I{ruta}
    I -->|/api/weather, /api/historico…| J[límite de API por IP<br/>30/min] --> K[handler]
    I -->|/| P[página + CSP]
    I -->|otra| X404[404]
```

Toda respuesta pasa por `send()`, que agrega los encabezados de seguridad y `Cache-Control: no-store`. Al terminar, el evento `finish` registra `http_request` con `reqId`, IP, ruta, código, duración y estado de la memoria.

## 4. Referencia de `server.mjs`

El archivo está dividido en secciones numeradas con comentarios `/* ==== N. … ==== */`. Las funciones de cada sección:

### 1. Configuración

| Función | Qué hace |
|---|---|
| `parsePasswordHash(text)` | Interpreta `scrypt:N:r:p:sal:hash`. Devuelve `{N, r, p, salt, hash}` o `null` si el formato o los costos no son razonables (N entre 1024 y 131072, r 1–16, p 1–4). |
| `loadConfig(env)` | Lee y valida todas las variables. Devuelve `{config, errors}`; nunca lanza. Los ayudantes internos `int`, `bool`, `userName` y `passwordHash` acumulan errores en vez de detenerse en el primero. **Nunca escribe `DATABASE_URL` en un mensaje** (lleva la contraseña). |

Resultado: la constante global `CFG`. Para agregar una variable, ver la sección 7.

### 2. Logging

| Función | Qué hace |
|---|---|
| `log(level, msg, fields)` | Escribe `{"ts", "level", "msg", ...fields}` en una línea. `debug`/`info` a stdout; `warn`/`error`/`fatal` a stderr; todo a `LOG_FILE` si existe. Filtra por `LOG_LEVEL`. |
| `errInfo(e)` | Resume un error para el log (`error`, `code`, `name`), incluido el motivo real que `fetch()` esconde en `e.cause` (DNS, conexión rechazada, TLS). |

Convención: `msg` es un identificador en `snake_case` (por ejemplo `upstream_error`), no una frase. La lista de eventos y su significado está en [OPERACION.md, sección 5](OPERACION.md#5-monitoreo).

### 3. Métricas y bases de datos

| Elemento | Qué hace |
|---|---|
| `metrics` | Contadores en memoria para `/api/status`: peticiones por código, rechazos por límite, éxitos y errores de WeatherLink, aciertos de memoria. Se reinician con el servidor. |
| `SCHEMA` (SQLite) | Esquema SQLite. Ver [BASE_DE_DATOS.md](BASE_DE_DATOS.md). |
| `stmt` | Consultas SQLite preparadas: `lectura`, `pronostico` (inserciones), `historicoLecturas`, `historicoPronosticos`, `lecturasDesde`, `pronosticosDesde` (para sincronizar), `conteo`, `ultimaCompleta` (última lectura con temperatura), y para el relleno `upsertLectura` (inserta o completa campos vacíos), `completasEntre` (detectar huecos), `metaGet` y `metaSet` (bloques ya consultados). |
| `num(v)` | Convierte a número; `null` si no es un número finito. |
| `toRecord(data)` | Convierte una respuesta de WeatherLink en `{lectura, pronosticos[]}` con los nombres de columna de la base. Es la única traducción WeatherLink → base, compartida por los dos motores. |
| `persistSqlite(rec, reqId)` | Inserta en SQLite en una transacción. Nunca lanza: registra `db_lectura_guardada`, `db_lectura_duplicada` o `db_error`. |
| `pgWhere()` | Servidor, puerto, base y usuario de PostgreSQL para los logs y `/api/status` (sin contraseña), vía `describeUrl`. |
| `pgSerial(fn)` | Encola una operación de PostgreSQL detrás de la anterior, para que escrituras y sincronización nunca se crucen. |
| `pgDown(e, op)` | Marca PostgreSQL como caído y lo registra **una vez por caída** (`pg_down` si estaba sano, `pg_unavailable` si nunca conectó); los reintentos siguientes van a `debug`. |
| `pgSyncFromSqlite()` | Copia a PostgreSQL lo que SQLite tiene y PostgreSQL no. |
| `pgConnectAndSync(motivo)` | Crea el esquema en PostgreSQL, sincroniza y lo marca sano (`pg_sync`). Se llama al arrancar y en cada reintento mientras esté caído. |
| `persistPg(rec, reqId)` | Encola la inserción en PostgreSQL; no hace nada si está caído (se recuperará al sincronizar). |
| `persist(data, reqId)` | Punto de entrada: `toRecord` → SQLite → PostgreSQL. Lo llama `weather()` cada vez que obtiene datos nuevos. |
| `fromStore(op, fromPg, fromSqlite)` | Lee de PostgreSQL si está sano y, si no, de SQLite. Devuelve `{rows, fuente}`; lanza `NO_STORE` si no hay ninguna base. |

### 4. Página y política de seguridad

Se lee `index.html` una vez y se calcula `scriptHashes` (SHA-256 de cada `<script>` en línea, normalizando saltos de línea CRLF a LF como hace el navegador). Con eso se arma `CSP`, que solo permite ejecutar **ese** script. `SECURITY_HEADERS` son los encabezados que acompañan toda respuesta.

### 5. Control de tasas

| Elemento | Qué hace |
|---|---|
| `RateLimiter` (clase) | Ventana deslizante aproximada por IP. `hit(ip)` devuelve `{allowed, limit, remaining, retryAfterS}`. `sweep()` limpia IP inactivas y, si hay demasiadas (`RATE_LIMIT_MAX_CLIENTS`), descarta el 10 % más antiguo (`rate_limiter_evicted`). Instancias: `limitAll` (120/min) y `limitApi` (30/min). |
| `FailureLimiter` (clase) | Cuenta solo los intentos de contraseña **fallidos** por IP (ventana fija). Mientras una IP está bloqueada no se verifica ninguna contraseña, ni siquiera la correcta. Instancia: `authFailures`. |
| `clientIp(req)` | IP del cliente. Con `TRUST_PROXY=true` toma la IP **más a la derecha** de `X-Forwarded-For` (la que agregó el proxy propio); sin él, la del socket. |

### 6. WeatherLink

| Función | Qué hace |
|---|---|
| `validatePayload(data)` | Exige un objeto, `lastReceived` válido y `forecastOverview` como lista si viene. Las medidas de `NUMERIC_FIELDS` pueden venir vacías (`null`: un sensor que no reportó, lectura parcial), pero si traen valor debe ser un número; si no, lanza. |
| `aUltimaCompleta(recibidoEnIso, valores)` | Arma el objeto `ultimaCompleta` (hora y temperatura, sensación, humedad, viento y dirección) que se adjunta mientras falten sensores. Al arrancar se toma de SQLite (`stmt.ultimaCompleta`); luego se actualiza con cada lectura que traiga temperatura. |
| `conEstadoDeSensores(data, reqId)` | Calcula qué sensores de `SENSORES_ACTUALES` vienen vacíos y devuelve el cuerpo que recibe la página: la respuesta de WeatherLink más `poliClima: { parcial, faltan, ultimaCompleta }`. Registra `station_sensors_missing` al empezar el problema y `station_sensors_ok` al resolverse, y alimenta `station.sensoresSinDato` de `/api/status`. Lo guardado en la base es siempre la respuesta original. |
| `fetchUpstream()` | Consulta WeatherLink con tiempo límite (`UPSTREAM_TIMEOUT_MS`), sin seguir redirecciones, leyendo por partes con tope de tamaño (`UPSTREAM_MAX_BYTES`), y valida. Los errores llevan `code`: `UPSTREAM_STATUS`, `UPSTREAM_TOO_LARGE`, `UPSTREAM_BAD_JSON`, `UPSTREAM_BAD_PAYLOAD`. |
| `weather(reqId)` | El corazón del servidor. Devuelve `{body, source}` con `source` = `HIT` (memoria vigente), `MISS` (consulta nueva) o `STALE` (WeatherLink falló y se sirve el último dato bueno, hasta `STALE_MAX_MS`). Si varias peticiones llegan a la vez, comparten **una sola** consulta (`inflight`). Con cada dato nuevo actualiza la memoria, registra `upstream_ok` (y `station_stale` si la estación lleva más de 30 min sin reportar) y llama a `persist()`. |

### 6b. Accesos y sesiones

| Elemento | Qué hace |
|---|---|
| `ACCESO` | Tabla ruta → roles permitidos. **Es el único lugar donde se decide quién ve qué.** |
| `safeEqualText(a, b)` | Compara textos en tiempo constante (vía SHA-256 + `timingSafeEqual`). |
| `decodeBasic(header)` | Extrae usuario y contraseña de `Authorization: Basic …`, con límites de longitud. |
| `derive(pass, h, salt)` | scrypt con los parámetros del hash guardado. |
| `identify(cred)` | Devuelve el rol (`analista`/`administrador`) o `null`. Tarda lo mismo exista o no el usuario, para no revelar cuáles existen. |
| `verifyBasic(req, res, ip, reqId, path, rechazar)` | `identify` + bloqueo por intentos fallidos (`auth_blocked`, `auth_failed`). |
| `guard(req, res, ip, permitidos, reqId, path)` | Protege una ruta restringida: 403 si el rol no está configurado; acepta la sesión de la página o, si no hay, autenticación Basic; 403 si el rol no tiene permiso. Si la petición viene de la página (`X-Requested-With: poli-clima`), el 401 va sin desafío para que el navegador no muestre su ventana de contraseña. |
| `readCookie`, `sessionFor`, `createSession`, `sweepSessions`, `tokenKey` | Sesiones en memoria. Se guarda solo la huella SHA-256 del token (`tokenKey`), nunca el token. Máximo 500; caducan con `SESSION_TTL_MS`. |
| `cookieIsSecure(req)`, `sessionCookie(req, token, maxAgeS)` | Arma la cookie `poli_sesion` (`HttpOnly`, `SameSite=Strict`, y `Secure` solo si el proxy de confianza indica HTTPS). |
| `fromPage(req)` | `true` si la petición trae `X-Requested-With: poli-clima`, es decir, viene de la propia página. |
| `login`, `logout`, `sessionInfo` | Manejadores de `/api/acceso`, `/api/salir` y `/api/sesion`. Los dos primeros solo aceptan peticiones marcadas por la página (`fromPage`). |

### 7. Servidor HTTP

| Función | Qué hace |
|---|---|
| `send(res, status, headers, body)` | Toda respuesta pasa por aquí: agrega encabezados de seguridad y no envía cuerpo en `HEAD`. |
| `sendJson(res, status, obj, headers)` | `send` con JSON. |
| `rateHeaders(r)` | Encabezados `RateLimit-*`. |
| `status()`, `dbStatus()`, `sqliteStatus()` | Arman la respuesta de `/api/status`. Estado: `starting`, `ok`, `degraded` (estación sin reportar, WeatherLink fallando con dato guardado, PostgreSQL caído o sensores sin dato) o `down`. Incluye `station.sensoresSinDato` y `weatherlinkApi` (el `status()` del cliente de la API v2, sin secretos, o `{configured: false}`). |
| `parseDay(s)`, `todayBogota()` | Validan `AAAA-MM-DD` (rechaza fechas imposibles como 2026-02-30) y dan el día actual de Bogotá. |
| `csvCell(v)`, `toCsv(rows, columns)` | CSV con BOM UTF-8 para Excel y protección contra inyección de fórmulas (antepone `'` a textos que empiezan por `=`, `+`, `-`, `@`). |
| `historico(res, searchParams, reqId)` | `/api/historico`: valida parámetros, convierte el rango de días de Bogotá a UTC, lee con `fromStore` y responde CSV o JSON. |
| `server` | El manejador principal: aplica el recorrido de la sección 3. |

### 6c. Relleno con la API oficial WeatherLink v2 (`weatherlink-api.mjs` y `server.mjs`)

`weatherlink-api.mjs` exporta `createWeatherLinkApi({baseUrl, apiKey, apiSecret, stationId, maxPerHour})` y `historicToRows(body, {estacionId, capturadoEn})`. El cliente tiene `canCall()`, `historic(inicioS, finS)` (máximo 24 h) y `status()` (sin secretos). Hace cumplir el uso responsable: clave en la URL y secreto en `X-Api-Secret`, nunca registrados; presupuesto propio (`WEATHERLINK_API_MAX_PER_HOUR`: 120/h por defecto; `loadConfig` no acepta más de 1.000) y ≥ 1,1 s entre llamadas; retroceso exponencial ante 429/5xx (1 min → 1 h) y desactivación ante 401/403. `historicToRows` convierte el archivo (sensor exterior + barómetro) a filas de `lecturas` en unidades métricas.

| Función (`server.mjs`) | Qué hace |
|---|---|
| `tieneHuecos(inicio, fin)` | ¿Hay en ese bloque algún tramo de más de 20 min sin lectura completa (con temperatura)? |
| `bloquesPendientes(ahoraMs)` | Bloques de 24 h (días UTC) de los últimos `WEATHERLINK_BACKFILL_DAYS` días que tienen huecos y no se consultaron ya: los de hace más de 2 días se piden una sola vez; los recientes, como mucho una vez por intervalo (anotado en `meta` como `relleno:<inicio>`). |
| `persistBackfill(rows, reqId)` | Guarda lo recuperado en SQLite (`upsertLectura`) y, si PostgreSQL está sano, en PostgreSQL (`upsertLecturas`); luego llama a `refrescarUltimaCompleta`. |
| `refrescarUltimaCompleta()` | Si el relleno trajo una lectura completa más reciente que la conocida, la usa como "última temperatura medida" de la página. |
| `dormir(ms)` | Pausa sin retener el proceso (para respetar el intervalo mínimo entre llamadas). |
| `relleno(motivo)` | Un ciclo: pide los bloques pendientes mientras el presupuesto lo permita y registra `weatherlink_backfill`; ante error registra `weatherlink_api_auth_error`, `weatherlink_api_backoff` o `weatherlink_api_error` y se detiene. Se ejecuta 3 s después de arrancar y cada `WEATHERLINK_BACKFILL_INTERVAL_MS` (1 h). |

### 7b. Recolector

`startCollector()` llama a `weather()` un segundo después de arrancar y luego cada `COLLECT_INTERVAL_MS`. Usa la misma memoria y la misma consulta en vuelo que `/api/weather`, así que no duplica tráfico hacia WeatherLink. Si la consulta falla, el error ya quedó en el log y se reintenta en el siguiente ciclo.

### 8. Apagado

`shutdown(signal, code)` (por `SIGTERM`, `SIGINT` o un error no controlado): detiene el recolector, deja de aceptar conexiones, cierra SQLite y el grupo de conexiones de PostgreSQL, vacía el archivo de log y sale. Si algo se cuelga, sale igual a los 10 s.

## 5. Referencia de `postgres.mjs`

Exporta:

| Exportación | Qué es |
|---|---|
| `LECTURA_COLS`, `PRONOSTICO_COLS` | Orden de columnas para insertar. **`server.mjs` también los usa para SQLite**: son la fuente única de las columnas que se guardan. |
| `describeUrl(url)` | `{host, port, database, user}` de una `DATABASE_URL`, **sin contraseña**, para los logs. |
| `createPgStore({url, connectTimeoutMs, onPoolError})` | Carga `pg`, crea un grupo de hasta 5 conexiones (tiempo límite de conexión 3 s, de consulta 15 s, `application_name = poli-clima`) y devuelve el almacén. |

El almacén devuelto:

| Método | Qué hace |
|---|---|
| `init()` | Crea tablas, índices y vista si no existen. |
| `insert(rec)` | Guarda una lectura y sus pronósticos en una transacción. Devuelve `{inserted, pronosticosNuevos}`. |
| `maxTimes()` | La hora de guardado (`capturado_en`) más reciente que ya tiene (ISO UTC), para sincronizar solo lo que falta. |
| `upsertLecturas(rows)` | Relleno: inserta las lecturas nuevas y, si ya había una fila en ese instante, completa solo sus campos vacíos (`COALESCE`). |
| `insertMany(lecturas, pronosticos)` | Copia en bloque desde SQLite, en una transacción. |
| `lecturas(stationId, desdeIso, hastaIso)`, `pronosticos(stationId, desde, hasta)` | Histórico, con el mismo formato de salida que SQLite (hora de Bogotá, km/h, centinelas convertidos a vacío). |
| `conteo()` | Totales y primera/última lectura. |
| `close()` | Cierra el grupo de conexiones. |

## 6. La página (`index.html`)

Todo está en un único `<script>` dentro de una función autoejecutable. Grupos de funciones, en el orden del archivo:

| Grupo | Funciones | Qué hacen |
|---|---|---|
| Datos fijos | `STATION_ID`, `DIRECT_URL`, `SNAPSHOT`, `PERIODS`, `ICONS` | La estación, la URL directa de respaldo, una lectura guardada para mostrar sin conexión, los cuatro tramos y los íconos SVG. |
| Utilidades DOM | `icon`, `el`, `esc` | Crear íconos y elementos; `esc` escapa texto antes de insertarlo como HTML. |
| Lenguaje sencillo | `describe`, `descFromIcon`, `iconFor`, `windWord`, `humidityWord`, `dirName`, `trendInfo` | Traducen lo que llega en inglés o en números a español: descripciones, intensidad del viento, humedad, dirección, tendencia de la presión. |
| Tiempo | `bogotaHour`, `currentPeriodIndex`, `hourLabel`, `hoursRange`, `conPunto`, `ageMinutes`, `paintStamp`, `stampText` | Hora de Bogotá, tramo actual y el sello "Actualizado hace X min", el aviso de estación sin reportar (más de 30 min) o el de sensores sin dato ("Los sensores exteriores… no reportan desde…"). Con lectura parcial, "Ahora en el campus" muestra la última temperatura medida rotulada con su hora y las métricas sin dato dicen desde cuándo y su último valor. |
| Recomendaciones | `buildModel`, `rainAdvice`, `jacketAdvice`, `windAdvice`, `bestWindow`, `findingHtml` | Convierten la respuesta en un modelo y aplican las reglas: paraguas (lluvia ≥ 40 % sí, ≥ 20 % opcional), chaqueta (≤ 12 °C abrigada, ≤ 18 °C ligera), viento (ráfaga ≥ 29 km/h) y mejor momento. |
| Pintar | `renderNow`, `renderAdvice`, `renderDay`, `renderMetrics`, `render` | Dibujan cada sección de la página a partir del modelo. |
| Histórico (analistas) | `bogotaDay`, `parseBogota`, `fechaHora`, `fetchPlain`, `historyMessage`, `niceScale`, `tramosContinuos`, `chartHtml`, `tableHtml`, `renderHistory`, `loadHistory` | Fechas en hora de Bogotá, gráfica de 24 h (la línea **se corta** donde pasan más de 10 min, `HUECO_MIN`, sin temperatura, o el doble del intervalo del recolector si es mayor; junto a registros del archivo, `fuente = api_v2`, el límite es 15 min, `ARCHIVO_MIN`, o el general si es mayor; una lectura vacía no cuenta como 0, un dato aislado se dibuja como punto, y una leyenda bajo la gráfica lo explica), tabla de últimas lecturas (o un aviso si no hay en 24 h) y descargas. La sección `#historico` está oculta (`hidden`) para la comunidad y solo aparece con sesión. Todas las peticiones llevan `X-Requested-With: poli-clima`. |
| Cuenta (esquina del encabezado) | `basicHeader`, `rolTexto`, `anunciar`, `openPanel`, `closePanel`, `renderAccount`, `irAlHistorico`, `showLogin`, `loginError`, `submitLogin`, `logout`, `checkSession` | El botón "Iniciar sesión" del encabezado abre un panel con el formulario; con sesión muestra la inicial y el usuario, y su menú lleva a "Ver el histórico guardado" y "Cerrar sesión". El panel se cierra con Escape (devuelve el foco al botón) o con un clic afuera; en celular ocupa el ancho con 16 px a cada lado. `anunciar` avisa a los lectores de pantalla ("Sesión iniciada…", "Sesión cerrada."). Si la página se abre sin el servidor, el botón se oculta. |
| Ciclo de datos | `getJson`, `load`, `refresh`, `refreshIfOld` | Orden de consulta: `/api/weather` → WeatherLink directo → `SNAPSHOT`. Se refresca cada 5 min, al volver a la pestaña o al recuperar conexión. |
| Tema | (al final) | Claro/oscuro, recordado en `localStorage`. |

Si cambia el script de la página, **reinicie el servidor**: la CSP lleva el hash del script y un script distinto sería bloqueado por el navegador.

## 7. Cómo extender

**Agregar una variable de configuración.** En `loadConfig`, léala con `int`, `bool` o una validación propia y agréguela al objeto `config`. Documéntela en `.env.example` y en la tabla del README si es de uso común. Agregue un caso inválido en `test/config.test.mjs`.

**Agregar una ruta.** Agréguela en el manejador de `server` antes del 404. Si es restringida, basta añadirla a `ACCESO` con sus roles: `guard()` la protege sin más código. Si consulta la base, use `fromStore()` para que funcione con PostgreSQL y con SQLite. Aplique `limitApi.hit(ip)` si es costosa. Agregue pruebas en el archivo de `test/` que corresponda.

**Agregar un rol.** Variables `X_USER`/`X_PASSWORD_HASH` en `loadConfig` (dentro de `config.auth`), el rol en `ROLES` de `scripts/crear-clave.mjs`, y el rol en las rutas de `ACCESO`.

**Agregar una columna a la base.** Ver [BASE_DE_DATOS.md, sección 8](BASE_DE_DATOS.md#8-cambiar-el-esquema).

**Cambiar una recomendación.** Las reglas están en `rainAdvice`, `jacketAdvice`, `windAdvice` y `bestWindow` de `index.html`. Después, reinicie el servidor.

## 8. Pruebas

```bash
npm test
```

Ejecutor integrado de Node (`node --test`), sin dependencias. Las pruebas son **de caja negra**: `test/helpers.mjs` arranca `server.mjs` como proceso aparte en un puerto libre, contra un WeatherLink falso en localhost, y las pruebas solo miran lo que vería un cliente u operador (respuestas HTTP, archivos, logs).

| Archivo | Qué cubre |
|---|---|
| `proxy.test.mjs` | `/api/weather`, memoria, consultas simultáneas, fallos y límites de WeatherLink, métodos y rutas, encabezados y CSP de la página, control de tasas. |
| `historico.test.mjs` | Recolector, días de Bogotá, versiones del pronóstico, CSV, parámetros inválidos, base desactivada. |
| `acceso.test.mjs` | Roles, credenciales, bloqueo por intentos, sesiones, cookies detrás de proxy, logs sin secretos. |
| `postgres.test.mjs` | PostgreSQL como principal, sincronización y respaldo con SQLite. Usa la base `policlima_test` (o `TEST_DATABASE_URL`); si no hay PostgreSQL, se omite. |
| `weatherlink-api.test.mjs` | Relleno con la API v2 contra una API falsa (`fakeWeatherLinkApi`, fixture `test/fixtures/weatherlink-historic.json` recortado de una respuesta real): conversión de unidades, credenciales solo donde corresponde y nunca en logs, presupuesto, no repetir bloques, retroceso ante 429, desactivación ante 401, completar lecturas parciales. |
| `respaldo.test.mjs` | `scripts/backup.mjs`: copia íntegra y rotación. |
| `config.test.mjs` | Variables inválidas detienen el arranque con mensaje; las válidas arrancan. |
| `documentacion.test.mjs` | Que la documentación siga al código: funciones, columnas, variables, rutas, eventos del log y archivos de despliegue. No arranca el servidor. Ver `CLAUDE.md`. |

Toda corrección o función nueva debería venir con su prueba.
