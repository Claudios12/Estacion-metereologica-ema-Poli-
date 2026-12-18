// Seam A · Servidor por HTTP — PostgreSQL como base principal y SQLite como respaldo.
//
// Usa una base de PRUEBA (nunca la real): TEST_DATABASE_URL, o la DATABASE_URL de .env con la base cambiada a
// policlima_test. Si no hay PostgreSQL disponible, estas pruebas se omiten (las de respaldo con PostgreSQL
// caído corren siempre). La base de prueba solo se toca para dejarla vacía antes de cada escenario; lo que el
// servidor guardó se verifica siempre por HTTP.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer as createNetServer, connect } from "node:net";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeWeatherLink, arrancar, esperar, carpetaTemporal, payload, LECTURA_FIJA } from "./helpers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIA = "desde=2026-11-10&hasta=2026-11-10";
const MIN = 60_000;

function urlDePrueba() {
  if (process.env.TEST_DATABASE_URL) { return process.env.TEST_DATABASE_URL; }
  const envFile = join(root, ".env");
  if (!existsSync(envFile)) { return null; }
  const linea = /^DATABASE_URL=(.+)$/m.exec(readFileSync(envFile, "utf8"));
  if (!linea) { return null; }
  const u = new URL(linea[1].trim());
  u.pathname = "/policlima_test";
  return u.toString();
}

const TEST_URL = urlDePrueba();
let pg = null;
try { pg = (await import("pg")).default; } catch { /* sin el paquete pg: se omiten las pruebas con PostgreSQL real */ }

async function pgDisponible() {
  if (!TEST_URL || !pg) { return false; }
  const c = new pg.Client({ connectionString: TEST_URL, connectionTimeoutMillis: 3000 });
  try { await c.connect(); await c.end(); return true; } catch { return false; }
}
const HAY_PG = await pgDisponible();
const motivo = HAY_PG ? false : "no hay una base PostgreSQL de prueba disponible (TEST_DATABASE_URL o DATABASE_URL en .env)";

/** Deja la base de prueba vacía, como recién creada. */
async function vaciarBaseDePrueba() {
  const c = new pg.Client({ connectionString: TEST_URL });
  await c.connect();
  await c.query("DROP VIEW IF EXISTS v_lecturas_bogota; DROP TABLE IF EXISTS lecturas, pronosticos CASCADE;");
  await c.end();
}

/** Arranca, espera a que la lectura llegue a la base indicada y ejecuta `fn`. */
async function sesion(env, fn, espera = ["pg_lectura_guardada", "pg_lectura_duplicada"]) {
  const app = await arrancar(env);
  try {
    await esperar(() => app.logs.find((l) => espera.includes(l.msg)), 8_000);
    return await fn(app);
  } finally { await app.detener(); }
}

const lecturas = (app, rango = DIA) => app.get(`/api/historico?tipo=lecturas&formato=json&${rango}`);

describe("PostgreSQL como base principal", { skip: motivo }, () => {
  let wl, tmp;
  before(async () => { await vaciarBaseDePrueba(); wl = await fakeWeatherLink(); tmp = carpetaTemporal(); });
  after(async () => { await wl.close(); tmp.limpiar(); });
  const env = () => ({ WEATHERLINK_BASE_URL: wl.url, DB_FILE: tmp.dbFile, DATABASE_URL: TEST_URL });

  test("crea sus tablas, guarda la lectura y el histórico sale de PostgreSQL con los mismos valores que SQLite", async () => {
    await sesion(env(), async (app) => {
      const res = await lecturas(app);
      assert.equal(res.headers.get("x-fuente-datos"), "postgresql");
      const h = await res.json();
      assert.equal(h.filas, 1);
      assert.deepEqual(h.datos[0], {
        hora_bogota: "2026-11-10 00:21:00",
        temperatura_c: 10.8, sensacion_c: 10.7, max_dia_c: 10.9, min_dia_c: 10.7,
        humedad_pct: 76.4,
        viento_kmh: 6.5, rafaga_kmh: 19.4, viento_dir_grados: 172,
        presion_mmhg: 758.1, tendencia_presion: "Falling Slowly",
        lluvia_dia_mm: 0, lluvia_temporada_mm: 929, fuente: "embebible"
      });
    });
  });

  test("el CSV es idéntico al que daba SQLite", async () => {
    await sesion(env(), async (app) => {
      const bytes = new Uint8Array(await (await app.get(`/api/historico?tipo=lecturas&${DIA}`)).arrayBuffer());
      const lineas = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes).replace(/^﻿/, "").split("\r\n");
      assert.equal(lineas[1], "2026-11-10 00:21:00,10.8,10.7,10.9,10.7,76.4,6.5,19.4,172,758.1,Falling Slowly,0,929");
    });
  });

  test("la misma lectura vista otra vez no se duplica en PostgreSQL", async () => {
    await sesion(env(), async (app) => {
      assert.equal((await (await lecturas(app)).json()).filas, 1);
    });
  });

  test("los pronósticos se archivan por tramo, con la fecha como texto", async () => {
    await sesion(env(), async (app) => {
      const res = await app.get(`/api/historico?tipo=pronosticos&formato=json&${DIA}`);
      assert.equal(res.headers.get("x-fuente-datos"), "postgresql");
      const { datos } = await res.json();
      assert.deepEqual(datos.map((d) => [d.fecha, d.tramo, d.temperatura_c, d.prob_lluvia_pct, d.descripcion, d.codigo_clima]), [
        ["2026-11-10", "mañana", 18, 21, "Cloudy", 14],
        ["2026-11-10", "tarde", 17, 44, "Drizzle", 31],
        ["2026-11-10", "noche", 10, 0, "Mostly Clear", 2],
        ["2026-11-10", "madrugada", 9, 28, "Drizzle", 31]
      ]);
    });
  });

  test("el resumen y /api/status muestran PostgreSQL como principal", async () => {
    await sesion(env(), async (app) => {
      const res = await app.get("/api/historico/resumen");
      assert.equal(res.headers.get("x-fuente-datos"), "postgresql");
      assert.deepEqual(await res.json(), {
        lecturas: 1, pronosticos: 4,
        primera: "2026-11-10T05:21:00.000Z", ultima: "2026-11-10T05:21:00.000Z", intervaloS: 300
      });
      const s = await app.json("/api/status");
      assert.equal(s.database.principal, "postgresql");
      assert.equal(s.database.postgresql.healthy, true);
      assert.equal(s.status === "degraded" && s.database.postgresql.healthy === false, false);
    });
  });

  test("la contraseña de PostgreSQL nunca aparece en los logs", async () => {
    await sesion(env(), async (app) => {
      const clave = decodeURIComponent(new URL(TEST_URL).password);
      assert.ok(clave.length > 0);
      assert.ok(!JSON.stringify(app.logs).includes(clave));
    });
  });
});

describe("Lo que ya estaba en SQLite se copia a PostgreSQL", { skip: motivo }, () => {
  let wl, tmp;
  before(async () => { await vaciarBaseDePrueba(); wl = await fakeWeatherLink(); tmp = carpetaTemporal(); });
  after(async () => { await wl.close(); tmp.limpiar(); });

  test("al conectarse por primera vez, PostgreSQL recibe el histórico anterior de SQLite", async () => {
    // 1) Sin PostgreSQL: la lectura A queda solo en SQLite.
    await sesion({ WEATHERLINK_BASE_URL: wl.url, DB_FILE: tmp.dbFile }, async () => {}, ["db_lectura_guardada"]);
    // 2) Con PostgreSQL y una lectura nueva B.
    wl.estado.body = payload({ lastReceived: LECTURA_FIJA + 5 * MIN, temperature: "11.2" });
    await sesion({ WEATHERLINK_BASE_URL: wl.url, DB_FILE: tmp.dbFile, DATABASE_URL: TEST_URL }, async (app) => {
      const sync = await app.esperarLog("pg_sync");
      assert.ok(sync.lecturas >= 1, "debió copiar la lectura anterior");
      const res = await lecturas(app);
      assert.equal(res.headers.get("x-fuente-datos"), "postgresql");
      assert.deepEqual((await res.json()).datos.map((d) => [d.hora_bogota, d.temperatura_c]), [
        ["2026-11-10 00:21:00", 10.8],
        ["2026-11-10 00:26:00", 11.2]
      ]);
    });
  });
});

describe("Si PostgreSQL no responde, SQLite respalda", () => {
  let wl, tmp;
  before(async () => { wl = await fakeWeatherLink(); tmp = carpetaTemporal(); });
  after(async () => { await wl.close(); tmp.limpiar(); });

  test("el servidor arranca igual, guarda en SQLite y sirve el histórico desde ahí", async () => {
    const caida = "postgresql://poli:clave-que-no-debe-salir@127.0.0.1:1/nada";
    await sesion({ WEATHERLINK_BASE_URL: wl.url, DB_FILE: tmp.dbFile, DATABASE_URL: caida, PG_RETRY_MS: "60000" }, async (app) => {
      const aviso = await app.esperarLog("pg_unavailable");
      assert.equal(aviso.level, "warn");
      const res = await lecturas(app);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("x-fuente-datos"), "sqlite");
      assert.equal((await res.json()).filas, 1);
      const s = await app.json("/api/status");
      assert.equal(s.status, "degraded");
      assert.equal(s.database.principal, "sqlite");
      assert.equal(s.database.postgresql.healthy, false);
      assert.ok(!JSON.stringify(app.logs).includes("clave-que-no-debe-salir"), "la contraseña no debe salir en los logs");
    }, ["db_lectura_guardada"]);
  });
});

describe("Cuando PostgreSQL vuelve, recupera lo que faltó", { skip: motivo }, () => {
  let wl, tmp, puente;
  before(async () => {
    await vaciarBaseDePrueba();
    wl = await fakeWeatherLink();
    tmp = carpetaTemporal();
    puente = await puenteTcp(new URL(TEST_URL));
  });
  after(async () => { await puente.apagar(); await wl.close(); tmp.limpiar(); });

  test("con PostgreSQL caído guarda en SQLite y, al volver, se lo copia sin intervención", async () => {
    const url = new URL(TEST_URL);
    url.hostname = "127.0.0.1";
    url.port = String(puente.puerto);
    const app = await arrancar({ WEATHERLINK_BASE_URL: wl.url, DB_FILE: tmp.dbFile, DATABASE_URL: url.toString(), PG_RETRY_MS: "1000" });
    try {
      await app.esperarLog("db_lectura_guardada", 8_000);
      assert.equal((await lecturas(app)).headers.get("x-fuente-datos"), "sqlite");

      await puente.encender(); // PostgreSQL "vuelve"
      const sync = await app.esperarLog("pg_sync", 10_000);
      assert.ok(sync.lecturas >= 1);
      const res = await lecturas(app);
      assert.equal(res.headers.get("x-fuente-datos"), "postgresql");
      assert.equal((await res.json()).filas, 1);
      assert.equal((await app.json("/api/status")).database.postgresql.healthy, true);
    } finally { await app.detener(); }
  });
});

/** Intermediario TCP hacia PostgreSQL que se puede encender y apagar, para simular una caída. */
async function puenteTcp(destino) {
  const libre = createNetServer();
  await new Promise((ok) => libre.listen(0, "127.0.0.1", ok));
  const puerto = libre.address().port;
  await new Promise((ok) => libre.close(ok));
  let server = null;
  const sockets = new Set();
  return {
    puerto,
    encender: () => new Promise((ok) => {
      server = createNetServer((cliente) => {
        const remoto = connect(Number(destino.port || 5432), destino.hostname === "localhost" ? "127.0.0.1" : destino.hostname);
        for (const s of [cliente, remoto]) { sockets.add(s); s.on("close", () => sockets.delete(s)); s.on("error", () => {}); }
        cliente.pipe(remoto).pipe(cliente);
      });
      server.listen(puerto, "127.0.0.1", ok);
    }),
    apagar: () => new Promise((ok) => {
      for (const s of sockets) { s.destroy(); }
      if (!server) { return ok(); }
      server.close(() => ok());
    })
  };
}
