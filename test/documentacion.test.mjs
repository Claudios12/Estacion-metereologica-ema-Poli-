// La documentación sigue al código: estas pruebas fallan cuando algo del código no está documentado donde corresponde.
// No arrancan el servidor; solo leen los archivos. Si una falla, el mensaje dice qué falta y en qué documento.
// Mapa de qué se documenta dónde: CLAUDE.md.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const leer = (f) => readFileSync(join(root, f), "utf8").replace(/\r\n/g, "\n");

const server = leer("server.mjs");
const postgres = leer("postgres.mjs");
const pagina = leer("index.html");
const docs = {
  readme: leer("README.md"),
  codigo: leer("docs/CODIGO.md"),
  base: leer("docs/BASE_DE_DATOS.md"),
  operacion: leer("docs/OPERACION.md"),
  despliegue: leer("docs/DESPLIEGUE.md"),
  envExample: leer(".env.example"),
  dockerfile: leer("Dockerfile")
};

/** Nombre escrito como código en Markdown: `nombre`, `nombre(…)` o `nombre.algo`. */
const enCodigo = (texto, nombre) => new RegExp("`" + nombre.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&") + "[`(.\\s]").test(texto);

function faltantes(nombres, texto) {
  return [...new Set(nombres)].filter((n) => !enCodigo(texto, n)).sort();
}

function sinFaltantes(lista, donde, que) {
  assert.deepEqual(lista, [], `${que} sin documentar en ${donde}: ${lista.join(", ")}`);
}

// ---------- Extracción desde el código ----------

const funcionesNivelSuperior = (src) => [
  ...[...src.matchAll(/^(?:async )?function (\w+)/gm)].map((m) => m[1]),
  ...[...src.matchAll(/^class (\w+)/gm)].map((m) => m[1]),
  ...[...src.matchAll(/^const (\w+) = (?:async )?\(/gm)].map((m) => m[1])
];

const scriptPagina = pagina.match(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/i)?.[1] ?? "";
// Funciones de la página: las declaradas con `function nombre(` (no las anónimas internas).
const funcionesPagina = [...scriptPagina.matchAll(/^\s*function (\w+)\s*\(/gm)].map((m) => m[1]);

const variablesEntorno = [
  ...[...server.matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1]),
  ...[...server.matchAll(/\b(?:int|bool|userName|passwordHash)\("([A-Z][A-Z0-9_]+)"/g)].map((m) => m[1])
];

function columnas(schema) {
  const tablas = {};
  for (const m of schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g)) {
    tablas[m[1]] = [...m[2].matchAll(/^\s+(\w+)\s+(?:TEXT|INTEGER|REAL|BIGSERIAL|TIMESTAMPTZ|DOUBLE PRECISION|JSONB|DATE)\b/gm)].map((c) => c[1]);
  }
  return tablas;
}
const esquemaSqlite = columnas(server.match(/const SCHEMA = `([\s\S]*?)`;/)[1]);
const esquemaPg = columnas(postgres.match(/const SCHEMA = `([\s\S]*?)`;/)[1]);
const columnasVista = (schema) => [...schema.matchAll(/\bAS (\w+)\s*,?\s*$/gm)].map((m) => m[1]);

const rutas = [
  ...[...server.matchAll(/path === "(\/[^"]*)"/g)].map((m) => m[1]),
  ...[...server.match(/const ACCESO = \{([\s\S]*?)\};/)[1].matchAll(/"(\/[^"]+)":/g)].map((m) => m[1])
];

// Eventos del log que piden atención (warn, error, fatal) con nombre fijo.
const eventosImportantes = [...server.matchAll(/\blog\("(warn|error|fatal)", "(\w+)"/g)].map((m) => m[2]);

const importsLocales = [...server.matchAll(/from "\.\/([^"]+)"/g)].map((m) => m[1]);

// ---------- Pruebas ----------

describe("Documentación del código (docs/CODIGO.md)", () => {
  it("cada función y clase de server.mjs está en la referencia", () => {
    sinFaltantes(faltantes(funcionesNivelSuperior(server), docs.codigo), "docs/CODIGO.md", "Funciones de server.mjs");
  });

  it("cada exportación y método del almacén de postgres.mjs está en la referencia", () => {
    const exportaciones = [...postgres.matchAll(/^export (?:async )?(?:function|const) (\w+)/gm)].map((m) => m[1]);
    const almacen = postgres.slice(postgres.indexOf("return {", postgres.indexOf("createPgStore")));
    const metodos = [...almacen.matchAll(/^\s{4}(?:async )?(\w+)\(/gm)].map((m) => m[1]);
    sinFaltantes(faltantes([...exportaciones, ...metodos], docs.codigo), "docs/CODIGO.md", "Elementos de postgres.mjs");
  });

  it("cada función de la página está en la referencia", () => {
    sinFaltantes(faltantes(funcionesPagina, docs.codigo), "docs/CODIGO.md (sección 6)", "Funciones de index.html");
  });

  it("cada archivo de scripts/ y de test/ aparece en el mapa", () => {
    const archivos = [
      ...readdirSync(join(root, "scripts")).map((f) => `scripts/${f}`),
      ...readdirSync(join(root, "test")).filter((f) => f.endsWith(".test.mjs")).map((f) => f)
    ];
    sinFaltantes(faltantes(archivos, docs.codigo), "docs/CODIGO.md", "Archivos");
  });
});

describe("Documentación de la base de datos (docs/BASE_DE_DATOS.md)", () => {
  it("SQLite y PostgreSQL tienen las mismas tablas y columnas (salvo meta, solo SQLite)", () => {
    const { meta, ...sqlite } = esquemaSqlite;
    assert.deepEqual(sqlite, esquemaPg, "Los esquemas de server.mjs (SQLite) y postgres.mjs (PostgreSQL) difieren: cambie los dos");
  });

  it("cada tabla y columna está en el diccionario de datos", () => {
    const nombres = Object.entries(esquemaSqlite).flatMap(([t, cols]) => [t, ...cols]);
    sinFaltantes(faltantes(nombres, docs.base), "docs/BASE_DE_DATOS.md", "Tablas o columnas");
  });

  it("las columnas calculadas de la vista están documentadas", () => {
    const vista = server.match(/CREATE VIEW IF NOT EXISTS v_lecturas_bogota AS([\s\S]*?)FROM lecturas;/)[1];
    sinFaltantes(faltantes(["v_lecturas_bogota", ...columnasVista(vista)], docs.base), "docs/BASE_DE_DATOS.md", "Columnas de la vista");
  });

  it("la versión del esquema que declara el código coincide con la documentada", () => {
    const version = server.match(/'schema_version', '(\d+)'/)[1];
    assert.match(docs.base, new RegExp("`schema_version = " + version + "`"), `docs/BASE_DE_DATOS.md debe decir \`schema_version = ${version}\``);
  });
});

describe("Configuración (.env.example)", () => {
  it("cada variable que lee el servidor está en .env.example", () => {
    const faltan = [...new Set(variablesEntorno)].filter((v) => !new RegExp(`^#?\\s*${v}=`, "m").test(docs.envExample)).sort();
    sinFaltantes(faltan, ".env.example", "Variables de entorno");
  });
});

describe("Rutas y eventos (README.md, docs/OPERACION.md)", () => {
  it("cada ruta del servidor está en la tabla de rutas del README", () => {
    const faltan = [...new Set(rutas)].filter((r) => !new RegExp("`(GET )?" + r.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&") + "[`\\s,?]").test(docs.readme)).sort();
    sinFaltantes(faltan, "README.md (Rutas)", "Rutas");
  });

  it("cada evento de log de nivel warn, error o fatal está en la tabla de monitoreo", () => {
    sinFaltantes(faltantes(eventosImportantes, docs.operacion), "docs/OPERACION.md (sección 5)", "Eventos del log");
  });
});

describe("Despliegue (docs/DESPLIEGUE.md, Dockerfile)", () => {
  it("cada archivo que server.mjs importa está en la lista de archivos obligatorios y en el Dockerfile", () => {
    sinFaltantes(faltantes(importsLocales, docs.despliegue), "docs/DESPLIEGUE.md (sección 1)", "Archivos importados por server.mjs");
    const copiados = docs.dockerfile.match(/^COPY .*$/gm).join(" ");
    const noCopiados = importsLocales.filter((f) => !copiados.includes(f));
    assert.deepEqual(noCopiados, [], `El Dockerfile no copia: ${noCopiados.join(", ")}`);
  });

  it("la versión mínima de Node es la misma en package.json y en la documentación", () => {
    const minima = JSON.parse(leer("package.json")).engines.node.replace(/^>=\s*/, "").replace(/\.0$/, "");
    for (const [nombre, texto] of Object.entries({ "README.md": docs.readme, "docs/DESPLIEGUE.md": docs.despliegue })) {
      assert.ok(texto.includes(minima), `${nombre} debe mencionar la versión mínima de Node ${minima}`);
    }
  });
});
