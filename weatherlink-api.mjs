// Cliente de la API oficial WeatherLink v2, usado SOLO para rellenar huecos del histórico.
//
// Uso responsable (lo hace cumplir este módulo, no quien lo llama):
//  - Las credenciales viven solo en el servidor. El `api-key` va en la URL (así lo exige la API) y el secreto en la
//    cabecera `X-Api-Secret`; por eso NINGUNA URL ni cabecera de esta API se registra ni aparece en un error.
//  - Presupuesto propio muy por debajo del límite de la API (10/s y 1.000–2.000/h por clave): `maxPerHour` llamadas por
//    hora y al menos `minIntervalMs` entre llamadas. Si no hay presupuesto, no se llama: se espera al siguiente ciclo.
//  - 429 o 5xx: retroceso exponencial (1 min, 2, 4… hasta 1 h). 401/403: se desactiva hasta reiniciar (credenciales
//    malas o secreto regenerado) para no insistir con una clave rechazada.
//  - Máximo 24 h por consulta a /historic.
// Sin dependencias: usa fetch de Node.

const HORA = 3_600_000;
const MAX_RANGO_S = 86_400;

const f2c = (f) => (f == null ? null : Math.round(((f - 32) * 5 / 9) * 10) / 10);
const mph2ms = (v) => (v == null ? null : Math.round(v * 0.44704 * 100) / 100);
const inhg2mmhg = (v) => (v == null ? null : Math.round(v * 25.4 * 10) / 10);

/**
 * Convierte una respuesta de /historic en filas de `lecturas` (mismo formato que las del recolector).
 * Toma el sensor exterior (registros con temp_last y hum_last) y el barómetro (bar_sea_level). Lo que el archivo no
 * trae (extremos del día, tendencia, lluvia del día y de la temporada) queda vacío.
 */
export function historicToRows(body, { estacionId, capturadoEn }) {
  const sensores = Array.isArray(body?.sensors) ? body.sensors : [];
  const conCampo = (campo) => sensores.find((s) => Array.isArray(s.data) && s.data.some((r) => r && campo in r));
  const exterior = sensores.find((s) => Array.isArray(s.data) && s.data.some((r) => r && "temp_last" in r && "hum_last" in r && !("temp_in_last" in r)));
  const barometro = conCampo("bar_sea_level");
  if (!exterior && !barometro) { return []; }

  const porTs = new Map();
  const tomar = (ts) => {
    if (!porTs.has(ts)) { porTs.set(ts, { exterior: null, barometro: null }); }
    return porTs.get(ts);
  };
  for (const r of exterior?.data ?? []) { if (Number.isInteger(r?.ts)) { tomar(r.ts).exterior = r; } }
  for (const r of barometro?.data ?? []) { if (Number.isInteger(r?.ts)) { tomar(r.ts).barometro = r; } }

  return [...porTs.entries()].sort((a, b) => a[0] - b[0]).map(([ts, { exterior: e, barometro: b }]) => ({
    estacion_id: estacionId,
    recibido_en: new Date(ts * 1000).toISOString(),
    capturado_en: capturadoEn,
    temperatura_c: f2c(e?.temp_last ?? null),
    sensacion_c: f2c(e?.thw_index_last ?? null),
    max_dia_c: null,
    min_dia_c: null,
    humedad_pct: e?.hum_last ?? null,
    viento_ms: mph2ms(e?.wind_speed_avg ?? null),
    rafaga_ms: mph2ms(e?.wind_speed_hi ?? null),
    viento_dir_grados: e?.wind_dir_of_prevail ?? null,
    presion_mmhg: inhg2mmhg(b?.bar_sea_level ?? null),
    tendencia_presion: null,
    lluvia_dia_mm: null,
    lluvia_temporada_mm: null,
    json_original: JSON.stringify({ fuente: "api_v2", ts, exterior: e, barometro: b }),
    fuente: "api_v2"
  }));
}

export function createWeatherLinkApi({ baseUrl, apiKey, apiSecret, stationId, maxPerHour, minIntervalMs = 1_100, timeoutMs = 15_000 }) {
  const base = baseUrl.replace(/\/+$/, "");
  const llamadas = [];          // instantes de las llamadas de la última hora
  const estado = { enabled: true, backoffUntil: 0, backoffMs: 0, total: 0, lastOkAt: null, lastErrorAt: null, lastError: null };
  let enVuelo = false;

  const usadasUltimaHora = (now) => {
    while (llamadas.length && now - llamadas[0] >= HORA) { llamadas.shift(); }
    return llamadas.length;
  };

  function fallo(mensaje, code, extra = {}) {
    Object.assign(estado, { lastErrorAt: new Date().toISOString(), lastError: mensaje });
    return Object.assign(new Error(mensaje), { code, ...extra });
  }

  return {
    /** ¿Se puede hacer una llamada ahora sin pasar el presupuesto ni insistir tras un error? */
    canCall(now = Date.now()) {
      if (!estado.enabled || enVuelo || now < estado.backoffUntil) { return false; }
      if (usadasUltimaHora(now) >= maxPerHour) { return false; }
      return !llamadas.length || now - llamadas[llamadas.length - 1] >= minIntervalMs;
    },

    /** Registros de archivo entre dos instantes (segundos Unix), como filas de `lecturas`. */
    async historic(startS, endS, { estacionId, capturadoEn = new Date().toISOString() } = {}) {
      const now = Date.now();
      if (!this.canCall(now)) { throw Object.assign(new Error("sin presupuesto o en espera"), { code: "WEATHERLINK_NO_BUDGET" }); }
      const inicio = Math.floor(startS);
      const fin = Math.min(Math.floor(endS), inicio + MAX_RANGO_S);
      const ruta = `/historic/${stationId}`;

      enVuelo = true;
      llamadas.push(now);
      estado.total += 1;
      let res;
      try {
        // La URL lleva el api-key: se arma aquí y no sale de esta función (ni en logs ni en errores).
        res = await fetch(`${base}${ruta}?api-key=${encodeURIComponent(apiKey)}&start-timestamp=${inicio}&end-timestamp=${fin}`, {
          headers: { "X-Api-Secret": apiSecret, Accept: "application/json", "User-Agent": "PoliClima/1.0" },
          signal: AbortSignal.timeout(timeoutMs),
          redirect: "error"
        });
      } catch (e) {
        enVuelo = false;
        throw fallo(`no se pudo contactar la API (${e?.cause?.code ?? e?.name ?? "error"})`, "WEATHERLINK_NETWORK", { ruta });
      }
      enVuelo = false;

      if (res.status === 401 || res.status === 403) {
        estado.enabled = false;
        throw fallo(`la API rechazó las credenciales (HTTP ${res.status})`, "WEATHERLINK_AUTH", { ruta, status: res.status });
      }
      if (res.status === 429 || res.status >= 500) {
        estado.backoffMs = Math.min(HORA, estado.backoffMs ? estado.backoffMs * 2 : 60_000);
        estado.backoffUntil = Date.now() + estado.backoffMs;
        throw fallo(`la API pidió esperar (HTTP ${res.status})`, "WEATHERLINK_BACKOFF", { ruta, status: res.status, esperaS: Math.round(estado.backoffMs / 1000) });
      }
      if (!res.ok) { throw fallo(`respuesta inesperada de la API (HTTP ${res.status})`, "WEATHERLINK_HTTP", { ruta, status: res.status }); }

      let body;
      try { body = await res.json(); } catch { throw fallo("la API devolvió un JSON inválido", "WEATHERLINK_BAD_JSON", { ruta }); }
      estado.backoffMs = 0;
      estado.lastOkAt = new Date().toISOString();
      return historicToRows(body, { estacionId, capturadoEn });
    },

    /** Estado público para /api/status: nunca incluye la clave ni el secreto. */
    status(now = Date.now()) {
      return {
        configured: true,
        enabled: estado.enabled,
        callsLastHour: usadasUltimaHora(now),
        maxPerHour,
        totalCalls: estado.total,
        backoffUntil: estado.backoffUntil > now ? new Date(estado.backoffUntil).toISOString() : null,
        lastOkAt: estado.lastOkAt,
        lastErrorAt: estado.lastErrorAt,
        lastError: estado.lastError
      };
    }
  };
}
