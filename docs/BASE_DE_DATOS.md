# Base de datos de Poli Clima

Diccionario de datos y esquema del histórico. Para qué sirve el histórico y cómo descargarlo: [README](../README.md#descargar-el-histórico). Para respaldarlo y operarlo: [OPERACION.md](OPERACION.md#4-respaldo-de-la-base-de-datos). Los términos (lectura, tramo, versión del pronóstico…) están definidos en [GLOSSARY.md](../GLOSSARY.md).

## 1. Visión general

El servidor guarda dos cosas cada vez que obtiene datos nuevos de WeatherLink (cada 5 minutos por el recolector, o antes si alguien abre la página y la memoria de 60 s ya venció):

- una **lectura**: lo que la estación midió en un instante;
- las **versiones del pronóstico** del día, una por tramo, solo cuando cambian.

Hay dos motores con **el mismo esquema lógico**:

| Motor | Papel | Dónde | Quién crea las tablas |
|---|---|---|---|
| **PostgreSQL** | Base principal (si hay `DATABASE_URL`) | La base indicada en `DATABASE_URL` (por convención `policlima`) | `postgres.mjs`, al conectarse (`init()`) |
| **SQLite** | Respaldo local siempre activo; base única si no hay PostgreSQL | `data/poli-clima.db` (`DB_FILE`) | `server.mjs`, al arrancar (constante `SCHEMA`) |

Las tablas se crean solas con `CREATE TABLE IF NOT EXISTS`: no hay que ejecutar ningún script SQL a mano. **No hay un sistema de migraciones**: un cambio de esquema en una base ya existente hay que aplicarlo a mano en las dos (ver sección 8).

```mermaid
erDiagram
    LECTURAS {
        bigint id PK
        text estacion_id "UNIQUE con recibido_en"
        timestamptz recibido_en "hora de la lectura (UTC)"
        timestamptz capturado_en "hora en que se guardó (UTC)"
        float temperatura_c
        float humedad_pct
        float viento_ms
        float presion_mmhg
        float lluvia_dia_mm
        jsonb json_original
    }
    PRONOSTICOS {
        bigint id PK
        text estacion_id
        timestamptz capturado_en "primera vez que se vio"
        date fecha "día pronosticado (Bogotá)"
        text tramo "mañana | tarde | noche | madrugada"
        float temperatura_c
        float prob_lluvia_pct
        text descripcion
        int codigo_clima
    }
    V_LECTURAS_BOGOTA {
        text hora_bogota
        float viento_kmh
        float rafaga_kmh
    }
    META {
        text clave PK "solo SQLite"
        text valor
    }
    LECTURAS ||..|| V_LECTURAS_BOGOTA : "vista sobre"
```

Las dos tablas **no tienen clave foránea entre sí**: se relacionan por `estacion_id` y por tiempo (`pronosticos.fecha` = día de Bogotá de `lecturas.recibido_en`). Así se compara lo pronosticado con lo ocurrido (ejemplo en la sección 7).

## 2. Tabla `lecturas`

Una fila por lectura de la estación. **No se repiten**: si WeatherLink entrega otra vez la misma lectura (misma `recibido_en`), se ignora (`UNIQUE (estacion_id, recibido_en)` + `INSERT OR IGNORE` / `ON CONFLICT DO NOTHING`).

| Columna | SQLite | PostgreSQL | Unidad | Campo de WeatherLink | Descripción |
|---|---|---|---|---|---|
| `id` | `INTEGER PRIMARY KEY` | `BIGSERIAL PRIMARY KEY` | — | — | Identificador interno. **No coincide entre SQLite y PostgreSQL**: no lo use para cruzar las dos bases. |
| `estacion_id` | `TEXT NOT NULL` | `TEXT NOT NULL` | — | (configuración `STATION_ID`) | Identificador de la estación en WeatherLink (32 caracteres hexadecimales). Permite guardar varias estaciones en la misma base. |
| `recibido_en` | `TEXT NOT NULL` | `TIMESTAMPTZ NOT NULL` | UTC | `lastReceived` (ms desde 1970) | **Hora de la lectura**: cuándo midió la estación. Es la columna de tiempo para analizar. |
| `capturado_en` | `TEXT NOT NULL` | `TIMESTAMPTZ NOT NULL` | UTC | — | Cuándo la guardó Poli Clima. Sirve para auditar retrasos, no para analizar el clima. |
| `temperatura_c` | `REAL` | `DOUBLE PRECISION` | °C | `temperature` | Temperatura del aire. |
| `sensacion_c` | `REAL` | `DOUBLE PRECISION` | °C | `temperatureFeelLike` | Sensación térmica (la calcula la consola). |
| `max_dia_c` | `REAL` | `DOUBLE PRECISION` | °C | `hiTemp` | Máxima del día hasta ese momento. |
| `min_dia_c` | `REAL` | `DOUBLE PRECISION` | °C | `loTemp` | Mínima del día hasta ese momento. |
| `humedad_pct` | `REAL` | `DOUBLE PRECISION` | % | `humidity` | Humedad relativa. |
| `viento_ms` | `REAL` | `DOUBLE PRECISION` | m/s | `wind` | Velocidad del viento. La vista la entrega en km/h. |
| `rafaga_ms` | `REAL` | `DOUBLE PRECISION` | m/s | `gust` | Ráfaga máxima. La vista la entrega en km/h. |
| `viento_dir_grados` | `REAL` | `DOUBLE PRECISION` | grados (0 = norte, 90 = este) | `windDirection` | Dirección **desde** la que sopla el viento. |
| `presion_mmhg` | `REAL` | `DOUBLE PRECISION` | mm Hg | `barometer` | Presión barométrica según la consola. |
| `tendencia_presion` | `TEXT` | `TEXT` | — | `barometerTrend` | Texto en inglés tal como llega (`Rising Slowly`, `Falling Rapidly`, `Steady`…), máximo 40 caracteres. |
| `lluvia_dia_mm` | `REAL` | `DOUBLE PRECISION` | mm | `rain` | Lluvia acumulada del día. |
| `lluvia_temporada_mm` | `REAL` | `DOUBLE PRECISION` | mm | `seasonalRain` | Lluvia acumulada de la temporada (la define la consola). |
| `json_original` | `TEXT NOT NULL` | `JSONB NOT NULL` | — | (respuesta completa) | Toda la respuesta de WeatherLink, ya validada. Permite recuperar después un campo que hoy no tiene columna. En las filas del relleno: `{fuente: "api_v2", ts, exterior, barometro}` con los registros de archivo tal como llegaron (unidades imperiales). |
| `fuente` | `TEXT NOT NULL DEFAULT 'embebible'` | `TEXT NOT NULL DEFAULT 'embebible'` | — | — | De dónde salió la fila: `embebible` (el recolector, cada 5 min) o `api_v2` (relleno de huecos con la API oficial, registros de archivo cada 15 min). Agregada en `schema_version = 2`. |

**Sobre las unidades.** Las del recolector son las que entrega la cuenta de WeatherLink de la estación (hoy métricas, con presión en mm Hg) y Poli Clima no las convierte. Las del relleno (`fuente = 'api_v2'`) llegan siempre en unidades imperiales y se convierten al guardar (°F→°C, mph→m/s, inHg→mm Hg); los extremos del día, la tendencia y la lluvia del día y de la temporada no vienen en el archivo y quedan vacíos. Si alguien cambia las unidades en la configuración de la cuenta, los datos nuevos llegarán en las unidades nuevas y quedarán mezclados con los anteriores: conviene acordar con el Responsable de la estación que no se cambien.

**Valores nulos.** Las columnas de medidas aceptan `NULL`. En la práctica no llegan nulas, porque el servidor rechaza una respuesta de WeatherLink a la que le falte alguna de las medidas numéricas principales (`validatePayload`), salvo `windDirection`, que no se valida.

Índices: `ix_lecturas_recibido (recibido_en)` para las consultas por rango de fechas, además del índice único `(estacion_id, recibido_en)`.

## 3. Tabla `pronosticos`

Una fila por **versión** del pronóstico: cada combinación distinta de temperatura, probabilidad de lluvia y descripción para una fecha y un tramo. Si WeatherLink entrega el mismo pronóstico otra vez, no se guarda (`UNIQUE (estacion_id, fecha, tramo, temperatura_c, prob_lluvia_pct, descripcion)`).

| Columna | SQLite | PostgreSQL | Campo de WeatherLink | Descripción |
|---|---|---|---|---|
| `id` | `INTEGER PRIMARY KEY` | `BIGSERIAL PRIMARY KEY` | — | Identificador interno (no coincide entre motores). |
| `estacion_id` | `TEXT NOT NULL` | `TEXT NOT NULL` | — | Igual que en `lecturas`. |
| `capturado_en` | `TEXT NOT NULL` | `TIMESTAMPTZ NOT NULL` | — | **Primera vez** que Poli Clima vio esta versión (UTC). |
| `fecha` | `TEXT NOT NULL` | `DATE NOT NULL` | `forecastOverview[].date` | Día pronosticado, en hora de Bogotá (`AAAA-MM-DD`). |
| `tramo` | `TEXT NOT NULL` | `TEXT NOT NULL` | clave `morning` / `afternoon` / `evening` / `night` | `mañana`, `tarde`, `noche` o `madrugada` (restricción `CHECK`). |
| `temperatura_c` | `REAL NOT NULL DEFAULT -999` | `DOUBLE PRECISION NOT NULL DEFAULT -999` | `temp` | Temperatura pronosticada (°C). **`-999` = no vino**. |
| `prob_lluvia_pct` | `REAL NOT NULL DEFAULT -1` | `DOUBLE PRECISION NOT NULL DEFAULT -1` | `chanceofrain` | Probabilidad de lluvia (%). **`-1` = no vino**. |
| `descripcion` | `TEXT NOT NULL DEFAULT ''` | `TEXT NOT NULL DEFAULT ''` | `weatherDesc` | Texto en inglés tal como llega (máx. 80 caracteres). A veces WeatherLink lo envía vacío (`''`) y solo trae el código. |
| `codigo_clima` | `INTEGER` | `INTEGER` | `weatherCode` | Código numérico del proveedor del pronóstico. Puede ser `NULL`. |

Tramos (hora de Bogotá): mañana 6 a. m.–12 p. m., tarde 12–6 p. m., noche 6–10 p. m., madrugada 10 p. m.–6 a. m.

**Por qué `-999`, `-1` y `''` en vez de `NULL`.** En SQLite y en PostgreSQL dos `NULL` nunca son iguales para una restricción `UNIQUE`: si se guardara `NULL`, el mismo pronóstico incompleto se insertaría una y otra vez. Con estos valores centinela la restricción funciona. **Las exportaciones (`/api/historico`) los devuelven como vacíos** (`NULLIF`); si consulta la tabla directamente con SQL, fíltrelos usted (ejemplo en la sección 7).

**Limitación conocida.** Si el pronóstico pasa de A a B y luego vuelve a A, la segunda aparición de A no se guarda (ya existe), así que `capturado_en` indica cuándo se vio **por primera vez** cada versión, no la secuencia completa de cambios.

Índice: `ix_pronosticos_fecha (fecha, tramo)`.

## 4. Vista `v_lecturas_bogota`

La forma recomendada de consultar las lecturas para análisis (Excel, Power BI, Python). Mismas filas que `lecturas`, con:

| Columna | Cálculo |
|---|---|
| `hora_bogota` | `recibido_en` en hora de Bogotá, texto `AAAA-MM-DD HH:MM:SS` |
| `viento_kmh`, `rafaga_kmh` | `viento_ms × 3,6` y `rafaga_ms × 3,6`, redondeados a 1 decimal |
| resto | `id`, `estacion_id`, temperaturas, humedad, dirección, presión, tendencia y lluvias, sin cambios |

No incluye `capturado_en`, `json_original` ni `fuente`.

Diferencia entre motores: en PostgreSQL la vista convierte con la zona `America/Bogota`; en SQLite resta 5 horas fijas (`'-5 hours'`). Dan lo mismo porque Colombia no tiene horario de verano.

## 5. Tabla `meta` (solo SQLite)

| Columna | Tipo | Descripción |
|---|---|---|
| `clave` | `TEXT PRIMARY KEY` | Nombre del dato |
| `valor` | `TEXT NOT NULL` | Valor |

Guarda `schema_version = 2` (la versión 2 agregó `lecturas.fuente`; un archivo de la versión 1 se migra solo al arrancar) y una fila `relleno:<inicio>` por cada bloque de 24 h ya consultado a la API v2 (`{"en": <cuándo>, "registros": <cuántos>}`), para no volver a pedirlo. PostgreSQL todavía no tiene su equivalente.

## 6. Cómo se escriben y se leen los datos

### Fechas y horas

- En SQLite las horas se guardan como **texto ISO 8601 en UTC** con milisegundos (`2026-11-17T16:39:00.000Z`). Ese formato se ordena bien como texto, por eso las comparaciones `recibido_en >= ?` funcionan.
- En PostgreSQL son `TIMESTAMPTZ` (internamente UTC).
- Todo lo que sale hacia el usuario (página, CSV, JSON) va en **hora de Bogotá**. Un rango `desde=2026-11-01&hasta=2026-11-01` significa del 1 de noviembre a las 00:00 de Bogotá (05:00 UTC) al 2 de noviembre a las 00:00 de Bogotá.

### Escritura (cada lectura nueva)

1. `weather()` obtiene una respuesta válida de WeatherLink.
2. `toRecord()` la convierte en una fila de `lecturas` y hasta cuatro de `pronosticos` por día pronosticado (una por tramo). Es la **misma conversión** para los dos motores.
3. `persistSqlite()` la guarda en SQLite dentro de una transacción.
4. `persistPg()` la pone en una fila de espera y la guarda en PostgreSQL, **solo si PostgreSQL está sano**. Si no lo está, no la intenta: se recuperará en la sincronización.

Un fallo de la base **nunca** tumba la página: queda como `db_error` (SQLite) o `pg_down` (PostgreSQL) en los logs.

### Sincronización SQLite → PostgreSQL

Al arrancar y cada vez que PostgreSQL vuelve después de una caída (`pgConnectAndSync`):

1. Pregunta a PostgreSQL cuál es su `capturado_en` (hora de guardado) más reciente de lecturas y de pronósticos (`maxTimes`).
2. Lee de SQLite todo lo **guardado después** de esas horas (`lecturasDesde`, `pronosticosDesde`). Si PostgreSQL está vacío, lo lee todo. Se compara por hora de guardado y no por hora de la lectura para que también viajen las lecturas antiguas que trae el relleno.
3. Lo inserta en PostgreSQL en una sola transacción (`insertMany`); lo repetido se ignora.

Consecuencia: la primera vez que se configura PostgreSQL recibe todo el histórico que ya tenía SQLite. Una fila parcial que el relleno **completó** mientras PostgreSQL estaba caído conserva su `capturado_en` original y no se vuelve a copiar (queda parcial en PostgreSQL hasta el siguiente relleno de ese día).

### Relleno con la API v2

`relleno()` (al arrancar y cada `WEATHERLINK_BACKFILL_INTERVAL_MS`) busca bloques de 24 h con tramos de más de 20 min sin lectura completa, los pide a la API y los guarda con `upsertLectura` (SQLite) y `upsertLecturas` (PostgreSQL): **inserta lo nuevo y completa los campos vacíos** de una fila que ya existía en ese instante, sin pisar lo que ya tenía.

### Lectura (histórico, resumen)

`fromStore()` lee de PostgreSQL si está sano; si no, o si la consulta falla en ese momento, lee de SQLite. La respuesta lleva la cabecera `X-Fuente-Datos: postgresql` o `sqlite`. Las consultas están limitadas a 100.000 filas y a `HISTORY_MAX_DAYS` días (31 por defecto).

## 7. Consultas de ejemplo

Todas funcionan en PostgreSQL. Las que llevan `date(...)` o `substr(...)` tienen su versión SQLite al lado.

**Temperatura media, mínima y máxima por día (hora de Bogotá):**

```sql
-- PostgreSQL y SQLite (usa la vista)
SELECT substr(hora_bogota, 1, 10)      AS dia,
       round(avg(temperatura_c), 1)    AS temp_media,
       min(temperatura_c)              AS temp_min,
       max(temperatura_c)              AS temp_max,
       count(*)                        AS lecturas
FROM v_lecturas_bogota
GROUP BY 1
ORDER BY 1;
```

**Lluvia total por día.** `lluvia_dia_mm` es un acumulado que se reinicia cada día, así que el total es el máximo del día, no la suma:

```sql
SELECT substr(hora_bogota, 1, 10) AS dia, max(lluvia_dia_mm) AS lluvia_mm
FROM v_lecturas_bogota
GROUP BY 1
ORDER BY 1;
```

**Huecos en el histórico** (más de 15 minutos entre lecturas: servidor apagado o estación sin reportar):

```sql
-- PostgreSQL
SELECT recibido_en AS desde, siguiente AS hasta, siguiente - recibido_en AS hueco
FROM (SELECT recibido_en, lead(recibido_en) OVER (ORDER BY recibido_en) AS siguiente FROM lecturas) t
WHERE siguiente - recibido_en > interval '15 minutes';

-- SQLite
SELECT recibido_en AS desde, siguiente AS hasta,
       round((julianday(siguiente) - julianday(recibido_en)) * 1440) AS minutos
FROM (SELECT recibido_en, lead(recibido_en) OVER (ORDER BY recibido_en) AS siguiente FROM lecturas)
WHERE round((julianday(siguiente) - julianday(recibido_en)) * 1440) > 15;
```

**Pronóstico contra realidad** (última versión del pronóstico de cada tramo frente a la temperatura media medida en ese tramo; ejemplo con la tarde, de 12:00 a 18:00):

```sql
-- PostgreSQL
WITH ultima AS (
  SELECT DISTINCT ON (fecha, tramo) fecha, tramo, temperatura_c, prob_lluvia_pct
  FROM pronosticos
  WHERE temperatura_c <> -999
  ORDER BY fecha, tramo, capturado_en DESC
)
SELECT u.fecha, u.temperatura_c AS pronosticada,
       round(avg(l.temperatura_c)::numeric, 1) AS medida
FROM ultima u
JOIN lecturas l
  ON (l.recibido_en AT TIME ZONE 'America/Bogota')::date = u.fecha
 AND extract(hour FROM l.recibido_en AT TIME ZONE 'America/Bogota') BETWEEN 12 AND 17
WHERE u.tramo = 'tarde'
GROUP BY u.fecha, u.temperatura_c
ORDER BY u.fecha;
```

**Extraer un campo que no tiene columna** desde la respuesta original:

```sql
-- PostgreSQL
SELECT recibido_en, json_original->>'barometerTrend' FROM lecturas LIMIT 5;
-- SQLite
SELECT recibido_en, json_extract(json_original, '$.barometerTrend') FROM lecturas LIMIT 5;
```

### Usuario de solo lectura (PostgreSQL)

Para conectar Power BI, Excel o Python directamente a la base, sin usar la cuenta de la aplicación:

```sql
CREATE ROLE lector LOGIN PASSWORD 'otra-clave-larga';
GRANT CONNECT ON DATABASE policlima TO lector;
GRANT USAGE ON SCHEMA public TO lector;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO lector;   -- incluye la vista
ALTER DEFAULT PRIVILEGES FOR ROLE poli_clima IN SCHEMA public GRANT SELECT ON TABLES TO lector;
```

El archivo SQLite también se puede abrir con [DB Browser for SQLite](https://sqlitebrowser.org/) o Python (`sqlite3`), pero **sobre una copia hecha con `npm run backup`**, no sobre el archivo en uso.

## 8. Cambiar el esquema

Como las tablas se crean con `IF NOT EXISTS`, editar `SCHEMA` en el código **solo afecta a bases nuevas**: en una base existente el cambio no se aplica. Para agregar una columna, por ejemplo `uv_indice`:

1. Agréguela en los **dos** esquemas: `SCHEMA` de `server.mjs` (SQLite) y `SCHEMA` de `postgres.mjs`.
2. Agréguela a `LECTURA_COLS` en `postgres.mjs` (de ahí la toman las inserciones de los dos motores y la sincronización) y a `toRecord()` en `server.mjs`.
3. Si debe salir en la descarga, agréguela a las consultas `historicoLecturas` (SQLite), `lecturas()` (PostgreSQL) y a `LECTURA_COLS` de la exportación en `server.mjs`.
4. En las bases que ya existen, aplíquela a mano con el servidor detenido y después de un respaldo:
   ```sql
   ALTER TABLE lecturas ADD COLUMN uv_indice REAL;              -- SQLite
   ALTER TABLE lecturas ADD COLUMN uv_indice DOUBLE PRECISION;  -- PostgreSQL
   ```
   Si cambia la vista: en PostgreSQL basta reiniciar (usa `CREATE OR REPLACE VIEW`); en SQLite hay que borrarla antes (`DROP VIEW v_lecturas_bogota;`), porque usa `CREATE VIEW IF NOT EXISTS`.
   En lugar del paso a mano, puede hacerse una migración automática al arrancar, como la de la versión 2 (`fuente`): en `server.mjs`, comprobar la columna con `PRAGMA table_info(lecturas)` y aplicar el `ALTER TABLE` (log `db_migrada`); en `postgres.mjs`, un `ALTER TABLE … ADD COLUMN IF NOT EXISTS` dentro de su `SCHEMA`.
5. Suba `schema_version` en `meta` y agregue una prueba en `test/historico.test.mjs`.
6. Los valores anteriores se pueden recuperar de `json_original` si el campo ya venía en la respuesta.

## 9. Tamaño esperado

Con una lectura cada 5 minutos: 288 lecturas al día, unas 105.000 al año. Medido en la base real: cada lectura ocupa unos 1,5 KB, casi todo por `json_original`. Eso da del orden de **0,5 MB al día y 150 a 250 MB al año** por motor, más los respaldos diarios. Los pronósticos son una fracción mínima (unas pocas filas por día). No hace falta depurar datos antiguos en varios años; si algún día hiciera falta, la forma de reducir el tamaño es vaciar `json_original` de las lecturas viejas, no borrarlas.
