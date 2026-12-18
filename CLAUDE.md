# Poli Clima — instrucciones para Claude

Servidor Node.js (`server.mjs`, `postgres.mjs`) y página (`index.html`) que publican el clima del campus del Politécnico Grancolombiano y guardan su histórico. Qué es y cómo se usa: `README.md`. Vocabulario: `GLOSSARY.md`.

## Regla: la documentación sigue al código

**Todo cambio de código se entrega con su documentación actualizada en el mismo cambio.** No basta con que pasen las pruebas de documentación: el texto debe describir el comportamiento actual (umbrales, valores por defecto, pasos, mensajes), no solo mencionar los nombres.

| Si cambia… | Actualice… |
|---|---|
| Una función, clase o constante con nombre en `server.mjs`, `postgres.mjs` o `index.html` | `docs/CODIGO.md` (referencia de la sección que corresponda) |
| Una tabla, columna, índice o la vista (en `SCHEMA` de `server.mjs` **y** de `postgres.mjs`) | `docs/BASE_DE_DATOS.md`; si afecta bases existentes, la sección 8 y `schema_version` en `meta` |
| Una variable de entorno en `loadConfig` | `.env.example` (comentada); la tabla de Configuración del `README.md` si es de uso común; `deploy/poli-clima.env.example` si importa en Linux |
| Una ruta HTTP o la tabla `ACCESO` | Tabla "Rutas" y "Quién puede ver qué" del `README.md` |
| Un evento de log `warn`, `error` o `fatal` | Tabla de eventos de `docs/OPERACION.md`, sección 5 |
| Un archivo que importa `server.mjs`, o lo que hace falta para ejecutarlo | `docs/DESPLIEGUE.md` sección 1, `docs/OPERACION.md` sección 2, `Dockerfile` (`COPY`) y el comentario de `deploy/poli-clima.service` |
| La instalación, el arranque, el lanzador o los requisitos | `docs/DESPLIEGUE.md` y `README.md` (Requisitos, Arrancar) |
| Algo que se ve en la página o una recomendación | `README.md`; las reglas en `docs/CODIGO.md` sección 6 |
| Un término del dominio nuevo o cambiado | `GLOSSARY.md` |
| Una prueba nueva o un archivo de `test/` | `docs/CODIGO.md` sección 8 |

## Cómo verificar

```bash
node --test test/documentacion.test.mjs   # rápido: ¿la documentación cubre el código?
npm test                                  # todo (unos 40 s; arranca el servidor)
```

`test/documentacion.test.mjs` falla si hay funciones, columnas, variables, rutas, eventos o archivos sin documentar, o si los esquemas de SQLite y PostgreSQL difieren. **No detecta** cambios de comportamiento con los mismos nombres (un umbral distinto, un paso nuevo): esos hay que revisarlos leyendo el diff.

## Seguimiento de cambios (lo usa la tarea programada de documentación)

El estado de la última sincronización de la documentación está en `.git/docs-sync.sha256` (dentro de `.git`, no se sube al repositorio). Para ver qué archivos de código cambiaron desde entonces:

```bash
sha256sum -c --quiet .git/docs-sync.sha256 2>/dev/null   # lista solo los que cambiaron (o desaparecieron)
git status --short                                         # archivos nuevos que aún no están en la lista
```

Después de dejar la documentación al día, registrar el nuevo estado:

```bash
sha256sum server.mjs postgres.mjs index.html package.json Dockerfile docker-compose.yml .env.example scripts/*.mjs deploy/* test/*.mjs > .git/docs-sync.sha256
```

## Lo que no se hace

- **La carpeta es solo para código y su documentación en Markdown.** No guardar aquí `.docx`, PDF, imágenes ni otros entregables.
- No hacer commit ni push salvo que Christian lo pida.
- No abrir `data/poli-clima.db` mientras el servidor esté corriendo (da `disk I/O error`): usar una copia hecha con `npm run backup`.
- No escribir contraseñas, hashes ni `DATABASE_URL` reales en la documentación ni en los logs.
- Respetar los saltos de línea existentes: los `.md`, `.mjs` e `index.html` del repositorio usan CRLF.
