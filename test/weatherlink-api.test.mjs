// Seam A · Servidor por HTTP — relleno de huecos del histórico con la API oficial WeatherLink v2, usada con
// responsabilidad: credenciales solo en el servidor, presupuesto de llamadas, retroceso ante errores.
// Todo contra una API falsa en localhost (nunca la real) y verificado por /api/historico, /api/status y los logs.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  fakeWeatherLink, fakeWeatherLinkApi, entornoApi, arrancar, esperar, dormir, carpetaTemporal, payload,
  WL_API_KEY, WL_API_SECRET
} from "./helpers.mjs";

const DIA_S = 86_400;
const bogota = (ms) => new Date(ms - 5 * 3_600_000).toISOString().slice(0, 10);
/** Lecturas desde anteayer hasta hoy (días de Bogotá). */
const ventana = (app) => {
  const ahora = Date.now();
  return app.json(`/api/historico?tipo=lecturas&formato=json&desde=${bogota(ahora - 6 * DIA_S * 1000)}&hasta=${bogota(ahora)}`);
};
const esperarRelleno = (app, ms = 10_000) => esperar(() => app.logs.find((l) => l.msg === "weatherlink_backfill" && l.llamadas > 0), ms);

function escenario({ api: inicialApi = {}, env = {}, wl: inicialWl = {} } = {}) {
  const ctx = {};
  before(async () => {
    ctx.wl = await fakeWeatherLink(inicialWl);
    ctx.api = await fakeWeatherLinkApi(inicialApi);
    ctx.tmp = carpetaTemporal();
    ctx.app = await arrancar({ WEATHERLINK_BASE_URL: ctx.wl.url, DB_FILE: ctx.tmp.dbFile, ...entornoApi(ctx.api, env) });
  });
  after(async () => { await ctx.app.detener(); await ctx.api.close(); await ctx.wl.close(); ctx.tmp.limpiar(); });
  return ctx;
}

describe("Relleno de huecos con la API v2", () => {
  const ctx = escenario();

  test("recupera del archivo de la estación lo que faltaba, convertido a unidades métricas", async () => {
    const log = await esperarRelleno(ctx.app);
    assert.ok(log.filas > 0, "debió guardar filas");
    const { datos } = await ventana(ctx.app);
    const fila = datos.find((d) => d.temperatura_c === 16.8);
    assert.ok(fila, `no apareció la lectura recuperada: ${JSON.stringify(datos.slice(0, 3))}`);
    // 62,3 °F, 61,8 °F de sensación, 1,67 mph de promedio, 4 mph de ráfaga, 29,765 inHg (valores del fixture real)
    assert.deepEqual(
      { t: fila.temperatura_c, s: fila.sensacion_c, h: fila.humedad_pct, v: fila.viento_kmh, r: fila.rafaga_kmh, d: fila.viento_dir_grados, p: fila.presion_mmhg },
      { t: 16.8, s: 16.6, h: 71.5, v: 2.7, r: 6.4, d: 45, p: 756 }
    );
    assert.equal(fila.fuente, "api_v2", "se distingue de lo que guardó el recolector");
    assert.equal(fila.max_dia_c, null, "el archivo no trae los extremos del día: quedan vacíos, no inventados");
    assert.equal(fila.lluvia_dia_mm, null);
  });

  test("la clave va en la URL y el secreto solo en la cabecera X-Api-Secret, en bloques de máximo 24 h", async () => {
    assert.ok(ctx.api.estado.hits >= 1);
    assert.deepEqual(ctx.api.estado.violaciones, []);
  });

  test("ni la clave ni el secreto aparecen en los logs ni en /api/status", async () => {
    const s = await ctx.app.json("/api/status");
    const todo = JSON.stringify(ctx.app.logs) + JSON.stringify(s);
    assert.ok(!todo.includes(WL_API_KEY), "la clave apareció");
    assert.ok(!todo.includes(WL_API_SECRET), "el secreto apareció");
  });

  test("/api/status informa el uso de la API frente al presupuesto", async () => {
    const { weatherlinkApi: w } = await ctx.app.json("/api/status");
    assert.equal(w.configured, true);
    assert.equal(w.enabled, true);
    assert.equal(w.maxPerHour, 120);
    assert.ok(w.callsLastHour >= 1 && w.callsLastHour <= 120);
  });
});

describe("Relleno: completa una lectura parcial en vez de duplicarla", () => {
  // Ayer a las 00:15 UTC: justo el primer registro que devuelve la API falsa para el bloque de ayer.
  const ayer = Math.floor(Date.now() / 1000 / DIA_S) * DIA_S - DIA_S;
  let wl, api, tmp;
  before(async () => {
    wl = await fakeWeatherLink({ body: payload({ lastReceived: (ayer + 900) * 1000, temperature: null, temperatureFeelLike: null, humidity: null, wind: null, windDirection: null }) });
    api = await fakeWeatherLinkApi();
    tmp = carpetaTemporal();
  });
  after(async () => { await api.close(); await wl.close(); tmp.limpiar(); });

  test("la fila parcial queda con los datos del archivo, sin repetirse y sin pisar lo que ya tenía", async () => {
    // 1) Sin la API: el recolector guarda la lectura parcial (con presión 758,1).
    const sinApi = await arrancar({ WEATHERLINK_BASE_URL: wl.url, DB_FILE: tmp.dbFile });
    await sinApi.esperarLog("db_lectura_guardada", 8_000);
    await sinApi.detener();
    // 2) Con la API: el relleno trae ese mismo instante completo (presión del archivo: 756,0).
    const app = await arrancar({ WEATHERLINK_BASE_URL: wl.url, DB_FILE: tmp.dbFile, ...entornoApi(api) });
    try {
      await esperarRelleno(app);
      const { datos } = await ventana(app);
      const hora = new Date((ayer + 900) * 1000 - 5 * 3_600_000).toISOString().replace("T", " ").slice(0, 19);
      const enEsaHora = datos.filter((d) => d.hora_bogota === hora);
      assert.equal(enEsaHora.length, 1, `debía haber una sola fila a las ${hora}`);
      assert.equal(enEsaHora[0].temperatura_c, 16.8, "el dato que faltaba se completó");
      assert.equal(enEsaHora[0].presion_mmhg, 758.1, "lo que ya estaba (presión del recolector) no se pisa");
    } finally { await app.detener(); }
  });
});

describe("Relleno: respeta el presupuesto de llamadas", () => {
  const ctx = escenario({ env: { WEATHERLINK_API_MAX_PER_HOUR: "1", WEATHERLINK_BACKFILL_DAYS: "5" } });

  test("con 1 llamada por hora, hace 1 aunque falten varios días, y avisa que quedan pendientes", async () => {
    const log = await esperarRelleno(ctx.app);
    await dormir(3_500); // varios ciclos de relleno (1 s en pruebas)
    assert.equal(ctx.api.estado.hits, 1);
    assert.ok(log.pendientes > 0, "debió informar bloques pendientes");
  });
});

describe("Relleno: no vuelve a pedir lo que ya consultó", () => {
  let wl, api, tmp;
  before(async () => { wl = await fakeWeatherLink(); api = await fakeWeatherLinkApi(); tmp = carpetaTemporal(); });
  after(async () => { await api.close(); await wl.close(); tmp.limpiar(); });

  test("tras reiniciar, los días ya consultados de hace más de 2 días no se piden otra vez", async () => {
    const env = { WEATHERLINK_BASE_URL: wl.url, DB_FILE: tmp.dbFile, ...entornoApi(api, { WEATHERLINK_BACKFILL_DAYS: "5" }) };
    const app1 = await arrancar(env);
    await esperar(() => app1.logs.find((l) => l.msg === "weatherlink_backfill" && l.pendientes === 0 && l.llamadas > 0), 20_000);
    await app1.detener();

    const antes = api.estado.rangos.length;
    const app2 = await arrancar(env);
    await dormir(4_000);
    await app2.detener();
    const limite = Math.floor(Date.now() / 1000) - 2 * DIA_S - DIA_S;
    const nuevosViejos = api.estado.rangos.slice(antes).filter(([inicio]) => inicio < limite);
    assert.deepEqual(nuevosViejos, [], "volvió a pedir días viejos ya consultados");
  });
});

describe("Relleno: si la API pide esperar (429)", () => {
  const ctx = escenario({ api: { status: 429 } });

  test("se detiene, espera con retroceso y no insiste en ráfaga", async () => {
    const aviso = await ctx.app.esperarLog("weatherlink_api_backoff", 8_000);
    assert.equal(aviso.level, "warn");
    assert.equal(aviso.esperaS, 60);
    await dormir(3_500);
    assert.equal(ctx.api.estado.hits, 1);
    assert.notEqual((await ctx.app.json("/api/status")).weatherlinkApi.backoffUntil, null);
  });

  test("el aviso de error no lleva la clave ni el secreto", async () => {
    const todo = JSON.stringify(ctx.app.logs);
    assert.ok(!todo.includes(WL_API_KEY) && !todo.includes(WL_API_SECRET));
  });
});

describe("Relleno: si la API rechaza las credenciales (401)", () => {
  const ctx = escenario({ api: { status: 401 } });

  test("se desactiva, avisa como error y no vuelve a intentar", async () => {
    const aviso = await ctx.app.esperarLog("weatherlink_api_auth_error", 8_000);
    assert.equal(aviso.level, "error");
    await dormir(3_500);
    assert.equal(ctx.api.estado.hits, 1);
    assert.equal((await ctx.app.json("/api/status")).weatherlinkApi.enabled, false);
  });

  test("el aviso de error no lleva la clave ni el secreto", async () => {
    const todo = JSON.stringify(ctx.app.logs);
    assert.ok(!todo.includes(WL_API_KEY) && !todo.includes(WL_API_SECRET));
  });
});

describe("Sin credenciales de la API v2", () => {
  let wl, tmp, app;
  before(async () => { wl = await fakeWeatherLink(); tmp = carpetaTemporal(); app = await arrancar({ WEATHERLINK_BASE_URL: wl.url, DB_FILE: tmp.dbFile }); });
  after(async () => { await app.detener(); await wl.close(); tmp.limpiar(); });

  test("todo funciona como antes y /api/status lo dice", async () => {
    assert.equal((await app.get("/api/weather")).status, 200);
    assert.deepEqual((await app.json("/api/status")).weatherlinkApi, { configured: false });
    assert.ok(!app.logs.some((l) => /^weatherlink_/.test(l.msg)));
  });
});
