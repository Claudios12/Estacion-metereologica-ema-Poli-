// Almacén PostgreSQL de Poli Clima (base principal). SQLite queda en server.mjs como respaldo local.
//
// Interfaz pequeña: init, insert, maxTimes, insertMany, upsertLecturas, lecturas, pronosticos, conteo, close.
// Todas las fechas salen ya formateadas igual que en SQLite (hora de Bogotá o ISO UTC), para que la página,
// el CSV y quien analice los datos reciban exactamente lo mismo venga de donde venga.
// Requiere el paquete `pg` (npm install). Solo se carga si hay DATABASE_URL.

const SCHEMA = `
CREATE TABLE IF NOT EXISTS lecturas (
  id                  BIGSERIAL PRIMARY KEY,
  estacion_id         TEXT             NOT NULL,
  recibido_en         TIMESTAMPTZ      NOT NULL,   -- hora de la lectura en la estación
  capturado_en        TIMESTAMPTZ      NOT NULL,   -- hora en que el servidor la guardó
  temperatura_c       DOUBLE PRECISION,
  sensacion_c         DOUBLE PRECISION,
  max_dia_c           DOUBLE PRECISION,
  min_dia_c           DOUBLE PRECISION,
  humedad_pct         DOUBLE PRECISION,
  viento_ms           DOUBLE PRECISION,
  rafaga_ms           DOUBLE PRECISION,
  viento_dir_grados   DOUBLE PRECISION,
  presion_mmhg        DOUBLE PRECISION,
  tendencia_presion   TEXT,
  lluvia_dia_mm       DOUBLE PRECISION,
  lluvia_temporada_mm DOUBLE PRECISION,
  json_original       JSONB            NOT NULL,   -- respuesta completa de WeatherLink
  fuente              TEXT             NOT NULL DEFAULT 'embebible',   -- 'embebible' (recolector) o 'api_v2' (relleno)
  UNIQUE (estacion_id, recibido_en)
);
ALTER TABLE lecturas ADD COLUMN IF NOT EXISTS fuente TEXT NOT NULL DEFAULT 'embebible';
CREATE INDEX IF NOT EXISTS ix_lecturas_recibido ON lecturas (recibido_en);

CREATE TABLE IF NOT EXISTS pronosticos (
  id              BIGSERIAL PRIMARY KEY,
  estacion_id     TEXT             NOT NULL,
  capturado_en    TIMESTAMPTZ      NOT NULL,       -- primera vez que se vio esta versión del pronóstico
  fecha           DATE             NOT NULL,       -- día pronosticado (hora de Bogotá)
  tramo           TEXT             NOT NULL CHECK (tramo IN ('mañana', 'tarde', 'noche', 'madrugada')),
  temperatura_c   DOUBLE PRECISION NOT NULL DEFAULT -999,
  prob_lluvia_pct DOUBLE PRECISION NOT NULL DEFAULT -1,
  descripcion     TEXT             NOT NULL DEFAULT '',
  codigo_clima    INTEGER,
  UNIQUE (estacion_id, fecha, tramo, temperatura_c, prob_lluvia_pct, descripcion)
);
CREATE INDEX IF NOT EXISTS ix_pronosticos_fecha ON pronosticos (fecha, tramo);

CREATE OR REPLACE VIEW v_lecturas_bogota AS
SELECT id,
       estacion_id,
       to_char(recibido_en AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI:SS') AS hora_bogota,
       temperatura_c, sensacion_c, max_dia_c, min_dia_c, humedad_pct,
       round((viento_ms * 3.6)::numeric, 1)::float8 AS viento_kmh,
       round((rafaga_ms * 3.6)::numeric, 1)::float8 AS rafaga_kmh,
       viento_dir_grados, presion_mmhg, tendencia_presion,
       lluvia_dia_mm, lluvia_temporada_mm
FROM lecturas;
`;

export const LECTURA_COLS = ["estacion_id", "recibido_en", "capturado_en", "temperatura_c", "sensacion_c", "max_dia_c", "min_dia_c",
  "humedad_pct", "viento_ms", "rafaga_ms", "viento_dir_grados", "presion_mmhg", "tendencia_presion", "lluvia_dia_mm",
  "lluvia_temporada_mm", "json_original", "fuente"];
export const PRONOSTICO_COLS = ["estacion_id", "capturado_en", "fecha", "tramo", "temperatura_c", "prob_lluvia_pct", "descripcion", "codigo_clima"];

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const ph = (n, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(", ");

const SQL_LECTURA = `INSERT INTO lecturas (${LECTURA_COLS.join(", ")}) VALUES (${ph(LECTURA_COLS.length)})
  ON CONFLICT (estacion_id, recibido_en) DO NOTHING`;
const SQL_PRONOSTICO = `INSERT INTO pronosticos (${PRONOSTICO_COLS.join(", ")}) VALUES (${ph(PRONOSTICO_COLS.length)})
  ON CONFLICT DO NOTHING`;

// Relleno: si ya hay una fila en ese instante (p. ej. una lectura parcial), solo se completan sus campos vacíos.
const COMPLETABLES = ["temperatura_c", "sensacion_c", "humedad_pct", "viento_ms", "rafaga_ms", "viento_dir_grados", "presion_mmhg"];
const SQL_UPSERT_LECTURA = `INSERT INTO lecturas (${LECTURA_COLS.join(", ")}) VALUES (${ph(LECTURA_COLS.length)})
  ON CONFLICT (estacion_id, recibido_en) DO UPDATE SET ${COMPLETABLES.map((c) => `${c} = COALESCE(lecturas.${c}, EXCLUDED.${c})`).join(", ")}`;

const lecturaValues = (r) => LECTURA_COLS.map((c) => r[c]);
const pronosticoValues = (r) => PRONOSTICO_COLS.map((c) => r[c]);

/** Datos de conexión que se pueden registrar (sin contraseña). */
export function describeUrl(url) {
  const u = new URL(url);
  return { host: u.hostname, port: Number(u.port || 5432), database: u.pathname.replace(/^\//, ""), user: decodeURIComponent(u.username) };
}

export async function createPgStore({ url, connectTimeoutMs = 3_000, onPoolError = () => {} }) {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({
    connectionString: url,
    max: 5,
    connectionTimeoutMillis: connectTimeoutMs,
    idleTimeoutMillis: 30_000,
    statement_timeout: 15_000,
    application_name: "poli-clima"
  });
  // Un cliente inactivo que pierde la conexión emite 'error' en el pool; sin este manejador tumbaría el proceso.
  pool.on("error", onPoolError);

  async function transaction(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (e) {
      try { await client.query("ROLLBACK"); } catch { /* conexión ya perdida */ }
      throw e;
    } finally { client.release(); }
  }

  return {
    async init() { await pool.query(SCHEMA); },

    /** Guarda una lectura con sus pronósticos. */
    insert(rec) {
      return transaction(async (c) => {
        const r = await c.query(SQL_LECTURA, lecturaValues(rec.lectura));
        let pronosticosNuevos = 0;
        for (const p of rec.pronosticos) { pronosticosNuevos += (await c.query(SQL_PRONOSTICO, pronosticoValues(p))).rowCount; }
        return { inserted: r.rowCount > 0, pronosticosNuevos };
      });
    },

    /** Lo más reciente que ya tiene PostgreSQL (ISO UTC), para copiar desde SQLite solo lo que falta. */
    async maxTimes() {
      const { rows } = await pool.query(`SELECT
        to_char((SELECT max(capturado_en) FROM lecturas) AT TIME ZONE 'UTC', ${ISO}) AS lecturas,
        to_char((SELECT max(capturado_en) FROM pronosticos) AT TIME ZONE 'UTC', ${ISO}) AS pronosticos`);
      return rows[0];
    },

    /** Copia en bloque (respaldo → principal). Devuelve cuántas filas eran nuevas. */
    insertMany(lecturas, pronosticos) {
      return transaction(async (c) => {
        let l = 0;
        let p = 0;
        for (const r of lecturas) { l += (await c.query(SQL_LECTURA, lecturaValues(r))).rowCount; }
        for (const r of pronosticos) { p += (await c.query(SQL_PRONOSTICO, pronosticoValues(r))).rowCount; }
        return { lecturas: l, pronosticos: p };
      });
    },

    /** Relleno desde la API v2: inserta lo nuevo y completa lo que estaba parcial. Devuelve filas afectadas. */
    upsertLecturas(rows) {
      return transaction(async (c) => {
        let n = 0;
        for (const r of rows) { n += (await c.query(SQL_UPSERT_LECTURA, lecturaValues(r))).rowCount; }
        return n;
      });
    },

    async lecturas(stationId, desdeIso, hastaIso) {
      const { rows } = await pool.query(`SELECT
          to_char(recibido_en AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI:SS') AS hora_bogota,
          temperatura_c, sensacion_c, max_dia_c, min_dia_c, humedad_pct,
          round((viento_ms * 3.6)::numeric, 1)::float8 AS viento_kmh, round((rafaga_ms * 3.6)::numeric, 1)::float8 AS rafaga_kmh,
          viento_dir_grados, presion_mmhg, tendencia_presion, lluvia_dia_mm, lluvia_temporada_mm, fuente
        FROM lecturas WHERE estacion_id = $1 AND recibido_en >= $2 AND recibido_en < $3
        ORDER BY recibido_en LIMIT 100000`, [stationId, desdeIso, hastaIso]);
      return rows;
    },

    async pronosticos(stationId, desde, hasta) {
      const { rows } = await pool.query(`SELECT
          to_char(capturado_en AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI:SS') AS capturado_bogota,
          to_char(fecha, 'YYYY-MM-DD') AS fecha, tramo,
          NULLIF(temperatura_c, -999) AS temperatura_c, NULLIF(prob_lluvia_pct, -1) AS prob_lluvia_pct,
          descripcion, codigo_clima
        FROM pronosticos WHERE estacion_id = $1 AND fecha >= $2::date AND fecha <= $3::date
        ORDER BY fecha, CASE tramo WHEN 'mañana' THEN 1 WHEN 'tarde' THEN 2 WHEN 'noche' THEN 3 ELSE 4 END, capturado_en
        LIMIT 100000`, [stationId, desde, hasta]);
      return rows;
    },

    async conteo() {
      const { rows } = await pool.query(`SELECT
          (SELECT count(*)::int FROM lecturas)    AS lecturas,
          (SELECT count(*)::int FROM pronosticos) AS pronosticos,
          to_char((SELECT min(recibido_en) FROM lecturas) AT TIME ZONE 'UTC', ${ISO}) AS primera,
          to_char((SELECT max(recibido_en) FROM lecturas) AT TIME ZONE 'UTC', ${ISO}) AS ultima`);
      return rows[0];
    },

    close() { return pool.end(); }
  };
}
