# Manual de despliegue de Poli Clima

Paso a paso para instalar Poli Clima en un equipo nuevo, trasladar los datos desde el equipo anterior y comprobar que quedó funcionando. Para la operación diaria (HTTPS, monitoreo, respaldos, qué hacer cuando algo falla): [OPERACION.md](OPERACION.md).

> **Qué está probado.** El servidor, las pruebas, `iniciar.cmd`, `npm start` y el respaldo se ejecutan y prueban en el repositorio. Los pasos de NSSM (servicio de Windows), systemd, Nginx y Docker son **plantillas sin probar en un servidor real**: ensáyelos en un equipo de prueba antes de producción.

## 0. Antes de empezar

| Necesita | Detalle |
|---|---|
| **Node.js 22.13 o superior** | Se recomienda la versión LTS 24 (`.nvmrc`). Con una anterior el servidor no arranca. |
| **Salida a Internet** hacia `https://www.weatherlink.com` (y `https://api.weatherlink.com` si usará el relleno con la API v2) | Si la red del Politécnico usa proxy o firewall de salida, pida que se permitan esos dominios. |
| **El código** | Repositorio `https://github.com/Claudios12/Estacion-metereologica-ema-Poli-` (rama `main`), o una copia de la carpeta. |
| **Acceso para instalar** | Administrador del equipo si se va a instalar Node, PostgreSQL o un servicio. |
| **PostgreSQL 14 o superior** (opcional) | Solo si se usará como base principal. Sin él, todo funciona con SQLite. |
| **Las contraseñas** del analista y del administrador | Se crean de nuevo en el equipo nuevo, o se copian sus huellas del `.env` anterior (sección 6). |

Decida antes en qué modalidad quedará:

| Modalidad | Para | Sección |
|---|---|---|
| **A. Windows, de escritorio** | Una demostración o un equipo que se queda encendido con la sesión abierta | 2 |
| **B. Windows, como servicio** | Un equipo o servidor Windows que debe seguir funcionando aunque nadie inicie sesión y tras reinicios | 3 |
| **C. Linux con systemd y Nginx** | Un servidor Linux con dominio y HTTPS | 4 |
| **D. Docker** | Un servidor que ya usa contenedores | 5 |

Recuerde: **el histórico solo crece mientras el servidor esté encendido**. Las modalidades B, C y D son las adecuadas para que funcione 24/7.

## 1. Qué archivos hacen falta

Con `git clone` llega todo lo necesario. Si copia la carpeta a mano, **estos son obligatorios**:

| Archivo o carpeta | Por qué |
|---|---|
| `server.mjs` | El servidor. |
| `postgres.mjs` | Lo importa `server.mjs` al arrancar. **Sin él el servidor no arranca, aunque no use PostgreSQL.** |
| `weatherlink-api.mjs` | Cliente de la API oficial WeatherLink v2 (relleno del histórico). Lo importa `server.mjs`: **obligatorio aunque no se configure la API.** |
| `index.html` | La página. |
| `package.json`, `package-lock.json` | Para `npm start`, `npm run …` e instalar `pg` en la versión exacta. |
| `scripts/` | Lanzador, creación de contraseñas y respaldo. |
| `iniciar.cmd` | Solo en Windows (modalidad A). |
| `.env.example` | Plantilla de configuración. |

**No copie** `node_modules/` (se reinstala con `npm install`; contiene partes propias de cada sistema operativo) ni `.git/` si no usa git. La carpeta `data/` y el archivo `.env` solo se copian al **trasladar** una instalación existente (sección 6), y `.env` contiene secretos (incluido `WEATHERLINK_API_SECRET`): muévalo por un medio seguro.

## 2. Modalidad A: Windows de escritorio

1. **Instale Node.js 24 LTS** desde [nodejs.org](https://nodejs.org) (instalador `.msi`, opciones por defecto). Abra una terminal nueva y compruebe:
   ```powershell
   node --version     # debe decir v22.13.0 o superior (idealmente v24.x)
   npm --version
   ```
2. **Obtenga el código** en una carpeta sin espacios raros, por ejemplo `C:\PoliClima`:
   ```powershell
   git clone https://github.com/Claudios12/Estacion-metereologica-ema-Poli-.git C:\PoliClima
   cd C:\PoliClima
   ```
   (Sin git: copie la carpeta con los archivos de la sección 1.)
3. **Cree la configuración:**
   ```powershell
   copy .env.example .env
   ```
   Para empezar no hace falta cambiar nada. Revise al menos `PORT` (8080 por defecto) y, si usará PostgreSQL, `DATABASE_URL` (sección 7).
4. **Cree las contraseñas** del analista y del administrador:
   ```powershell
   npm run crear-clave -- analista
   npm run crear-clave -- administrador
   ```
   Cada comando **muestra la contraseña una sola vez**: guárdela en un gestor de contraseñas y entréguela por un canal seguro.
5. **Arranque** con doble clic en `iniciar.cmd` (o `.\iniciar.cmd` desde PowerShell). La primera vez instala lo que falte (`npm ci`), arranca el servidor y abre `http://localhost:8080`.
6. **Si otros equipos de la red deben verla**, abra el puerto en el firewall de Windows (PowerShell como administrador):
   ```powershell
   New-NetFirewallRule -DisplayName "Poli Clima" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
   ```
   y entre desde ellos con `http://<IP-del-equipo>:8080`. Para uso fuera de la red interna, use HTTPS (modalidad C u [OPERACION.md, sección 3](OPERACION.md#3-https-con-un-proxy-inverso)).
7. **Compruebe** con la lista de la sección 8.

Mientras la ventana de `iniciar.cmd` esté abierta, el servidor funciona; al cerrarla o cerrar sesión, se detiene.

## 3. Modalidad B: Windows como servicio (NSSM)

Haga primero los pasos 1 a 4 de la modalidad A y compruebe que arranca con `iniciar.cmd`. Ciérrelo después.

1. **Instale las dependencias** (si no lo hizo `iniciar.cmd`):
   ```powershell
   cd C:\PoliClima
   npm ci --omit=dev
   ```
2. **Descargue [NSSM](https://nssm.cc/)** y deje `nssm.exe` en una carpeta del `PATH` (por ejemplo `C:\Windows\System32`).
3. **Registre el servicio** (PowerShell como administrador). Ajuste la ruta de `node.exe` si la suya es distinta (`where.exe node`):
   ```powershell
   mkdir C:\PoliClima\logs
   nssm install PoliClima "C:\Program Files\nodejs\node.exe" "--env-file=.env server.mjs"
   nssm set PoliClima AppDirectory C:\PoliClima
   nssm set PoliClima AppStdout C:\PoliClima\logs\salida.log
   nssm set PoliClima AppStderr C:\PoliClima\logs\errores.log
   nssm set PoliClima AppRotateFiles 1
   nssm set PoliClima AppRotateBytes 10485760
   nssm set PoliClima Start SERVICE_AUTO_START
   nssm start PoliClima
   ```
   **Importante:** `--env-file=.env` es lo que hace que el servicio lea el `.env`. Con `node server.mjs` a secas arrancaría **sin** contraseñas ni PostgreSQL (`iniciar.cmd` lo agrega solo; el servicio no).
4. **Compruebe** que el servicio está en ejecución (`nssm status PoliClima` o `services.msc`) y siga la lista de la sección 8. Los logs quedan en `C:\PoliClima\logs\`.
5. **Programe el respaldo diario** en el Programador de tareas: acción `C:\Program Files\nodejs\node.exe`, argumentos `scripts\backup.mjs --dir D:\Respaldos\PoliClima`, iniciar en `C:\PoliClima`, diaria a las 3:15 a. m., "Ejecutar tanto si el usuario inició sesión como si no". Copie esa carpeta de respaldos fuera del equipo ([OPERACION.md, sección 4](OPERACION.md#4-respaldo-de-la-base-de-datos)).

Comandos útiles: `nssm restart PoliClima` (tras cambiar `.env` o `index.html`), `nssm stop PoliClima`, `nssm edit PoliClima` (editar con ventana), `nssm remove PoliClima confirm` (desinstalar).

Si el servicio no arranca, mire primero `logs\errores.log`: el servidor explica el motivo en una línea `"level":"fatal"`. Compruebe también que la cuenta del servicio vea un Node 22.13+.

## 4. Modalidad C: Linux con systemd y Nginx

Plantillas en `deploy/`. Comandos para Debian/Ubuntu; ajuste rutas en otras distribuciones.

1. **Instale Node.js 24 LTS** (desde [nodejs.org](https://nodejs.org/en/download) o el gestor de paquetes que indique allí) y compruebe `node --version` ≥ 22.13. Anote la ruta de `which node`.
2. **Cree el usuario y las carpetas:**
   ```bash
   sudo useradd --system --home /opt/poli-clima --shell /usr/sbin/nologin poli-clima
   sudo git clone https://github.com/Claudios12/Estacion-metereologica-ema-Poli-.git /opt/poli-clima
   sudo mkdir -p /var/lib/poli-clima /var/backups/poli-clima
   sudo chown poli-clima: /var/lib/poli-clima /var/backups/poli-clima
   cd /opt/poli-clima && sudo npm ci --omit=dev
   ```
   El código queda de solo lectura para el servicio; solo puede escribir en `/var/lib/poli-clima`.
3. **Configuración:**
   ```bash
   sudo cp deploy/poli-clima.env.example /etc/poli-clima.env
   sudo chmod 600 /etc/poli-clima.env
   sudo nano /etc/poli-clima.env     # revisar; agregar DATABASE_URL si usa PostgreSQL
   ```
   Agregue las contraseñas (en un servidor no se usa `.env`, por eso `--sin-archivo`):
   ```bash
   node scripts/crear-clave.mjs analista --sin-archivo        # copie las dos líneas que imprime a /etc/poli-clima.env
   node scripts/crear-clave.mjs administrador --sin-archivo
   ```
4. **Servicio:** si `which node` no es `/usr/bin/node`, corrija `ExecStart` en `deploy/poli-clima.service`. Luego:
   ```bash
   sudo cp deploy/poli-clima.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now poli-clima
   journalctl -u poli-clima -f        # debe aparecer server_started
   ```
5. **HTTPS con Nginx:** copie `deploy/nginx.conf` a `/etc/nginx/sites-available/poli-clima`, cambie `clima.ejemplo.edu.co` y las rutas de los certificados por los reales, enlácelo en `sites-enabled`, y `sudo nginx -t && sudo systemctl reload nginx`. La configuración de ejemplo ya trae `HOST=127.0.0.1` y `TRUST_PROXY=true`, que son los correctos con Nginx delante. **Lea antes** [OPERACION.md, sección 3](OPERACION.md#3-https-con-un-proxy-inverso).
6. **Respaldo diario** (cron de root o del usuario `poli-clima`):
   ```
   15 3 * * *  cd /opt/poli-clima && DB_FILE=/var/lib/poli-clima/poli-clima.db /usr/bin/node scripts/backup.mjs --dir /var/backups/poli-clima
   ```
7. **Compruebe** con la sección 8, usando `https://<dominio>`.

## 5. Modalidad D: Docker

```bash
git clone https://github.com/Claudios12/Estacion-metereologica-ema-Poli-.git poli-clima && cd poli-clima
docker compose up -d --build
docker compose logs -f              # debe aparecer server_started
```

- La base SQLite vive en el volumen `poli-data` (`/data` dentro del contenedor) y sobrevive a reconstrucciones.
- Las contraseñas y `DATABASE_URL` van en `environment:` de `docker-compose.yml` (o en un archivo `env_file:` que no se suba al repositorio). Genere las líneas con `node scripts/crear-clave.mjs analista --sin-archivo` en cualquier equipo con Node.
- Si PostgreSQL corre en el mismo equipo pero fuera de Docker, desde el contenedor no es `localhost`: use `host.docker.internal` (Windows/macOS) o la IP del equipo.
- Detrás de un proxy con HTTPS: `TRUST_PROXY: "true"` y no publique el puerto 8080 al exterior.
- Respaldo: `docker compose exec poli-clima node scripts/backup.mjs --dir /data/backups`, y copie el resultado fuera del servidor ([OPERACION.md, sección 4](OPERACION.md#4-respaldo-de-la-base-de-datos)).

## 6. Trasladar una instalación existente a un equipo nuevo

Lo que hay que llevar del equipo anterior al nuevo:

| Qué | Cómo |
|---|---|
| **Histórico en SQLite** | En el equipo anterior: `npm run backup` (copia consistente, aunque el servidor esté encendido). Lleve el archivo `backups/poli-clima_AAAAMMDD-HHMMSS.db` al nuevo y, **con el servidor nuevo detenido**, póngalo como `data/poli-clima.db` (o la ruta de `DB_FILE`). No copie a mano el `.db` en uso ni sus archivos `-wal`/`-shm`. |
| **Histórico en PostgreSQL** | Vea abajo. |
| **Contraseñas** | Copie del `.env` anterior las líneas `ANALYST_USER`, `ANALYST_PASSWORD_HASH`, `ADMIN_USER` y `ADMIN_PASSWORD_HASH`: las contraseñas siguen siendo las mismas. O cree contraseñas nuevas con `npm run crear-clave`. |
| **Resto de la configuración** | Revise el `.env` anterior y pase lo que se haya cambiado respecto de `.env.example` (puerto, `TRUST_PROXY`, `LOG_FILE`…). |
| Sesiones abiertas, contadores de tasas | No se trasladan (viven en memoria). Los usuarios tendrán que volver a iniciar sesión. |

**Con PostgreSQL**, dos caminos:

- **Más simple: deje que se sincronice solo.** Cree la base vacía en el servidor PostgreSQL nuevo (sección 7), traslade el archivo SQLite como se explicó arriba y arranque. En la primera conexión el servidor copia a PostgreSQL **todo** el histórico de SQLite (log `pg_sync` con el número de filas). Sirve si el SQLite del equipo anterior estaba completo, que es lo normal porque siempre se guarda en las dos.
- **Copia exacta de PostgreSQL:** en el servidor anterior, `pg_dump -Fc -U poli_clima -h <servidor-anterior> policlima > policlima.dump`; en el nuevo, con la base `policlima` recién creada y **antes de arrancar Poli Clima por primera vez** (si arranca antes, crea las tablas y la restauración choca con ellas):
  ```bash
  pg_restore -U poli_clima -h <servidor-nuevo> -d policlima --no-owner policlima.dump
  ```

**Para no perder lecturas durante el traslado:** detenga el servidor anterior **justo después** de hacer el respaldo y arranque el nuevo cuanto antes. Las lecturas del intervalo en que ninguno de los dos esté encendido se pierden, salvo que el equipo nuevo tenga configuradas las credenciales de la API v2 (`WEATHERLINK_API_KEY` y `WEATHERLINK_API_SECRET`): en ese caso el relleno las recupera solo del archivo de la estación, con registros cada 15 min ([OPERACION.md](OPERACION.md), sección 3d).

## 7. PostgreSQL (opcional)

1. **Instale PostgreSQL** 14 o superior. En Windows, el instalador de [postgresql.org](https://www.postgresql.org/download/windows/) (incluye pgAdmin). Anote la contraseña del superusuario `postgres`: solo se usa para este paso.
2. **Cree un usuario y una base propios de la aplicación** (en `psql` o en la herramienta de consultas de pgAdmin, conectado como `postgres`):
   ```sql
   CREATE ROLE poli_clima LOGIN PASSWORD 'una-clave-larga-y-aleatoria';
   CREATE DATABASE policlima OWNER poli_clima ENCODING 'UTF8';
   ```
3. **En `.env`** (o `/etc/poli-clima.env`, o el `environment:` de Docker):
   ```
   DATABASE_URL=postgresql://poli_clima:una-clave-larga-y-aleatoria@localhost:5432/policlima
   ```
   Si la clave tiene caracteres como `@`, `:` o `/`, escríbalos codificados (`%40`, `%3A`, `%2F`).
4. **Dependencias:** `npm ci --omit=dev` (el lanzador y la imagen de Docker lo hacen solos).
5. **Arranque** y busque en el log `pg_sync` (conectó y sincronizó). Si aparece `pg_unavailable`, revise servidor, puerto, usuario y clave: mientras tanto el servicio sigue funcionando con SQLite y reintenta cada minuto.

Tablas, vista y consultas de ejemplo: [BASE_DE_DATOS.md](BASE_DE_DATOS.md). Usuario de solo lectura para analistas: [BASE_DE_DATOS.md, sección 7](BASE_DE_DATOS.md#usuario-de-solo-lectura-postgresql).

## 8. Comprobar que quedó funcionando

Cambie `http://localhost:8080` por la dirección real. En Windows PowerShell use `curl.exe` (no `curl`, que es otro comando). `<clave-admin>` es la contraseña del administrador.

| # | Prueba | Resultado esperado |
|---|---|---|
| 1 | Log de arranque | Aparece `server_started` con `"node":"v22.13"` o superior, y `db_ready`. **No** aparece `auth_not_configured` (si aparece, faltan las contraseñas). |
| 2 | `curl.exe -i http://localhost:8080/healthz` | `200` y `{"status":"ok"}` |
| 3 | Abrir `http://localhost:8080` en el navegador | La página muestra la temperatura actual y "Actualizado hace X minutos", no "Última lectura guardada". Si dice que los sensores exteriores no reportan, la instalación está bien: es la estación (avise al Responsable de la estación). |
| 4 | `curl.exe -i http://localhost:8080/api/weather` | `200` con encabezado `X-Cache: MISS` o `HIT`. Un `502` indica que no hay salida a WeatherLink. |
| 5 | `curl.exe -u admin:<clave-admin> http://localhost:8080/api/status` | `"status":"ok"` (o `starting` en el primer minuto). Con PostgreSQL: `"principal":"postgresql"` y `"healthy":true`. |
| 6 | Esperar 5 minutos y repetir el 5 | `database.lecturas` aumentó. En el log hay `db_lectura_guardada` (y `pg_lectura_guardada` con PostgreSQL). |
| 7 | En la página, sección **Analistas**, entrar como analista | Se ven el resumen, la gráfica y la descarga del CSV. |
| 8 | Si trasladó datos | `/api/status` muestra en `database.primera` la fecha de la primera lectura del equipo anterior. |
| 9 | Reiniciar el equipo (modalidades B, C, D) | El servicio vuelve solo y la prueba 2 responde. |
| 10 | Ejecutar el respaldo a mano una vez | Log `backup_ok` y el archivo en la carpeta de respaldos. |

## 9. Actualizar a una versión nueva

1. **Respaldo** (`npm run backup` y, con PostgreSQL, `pg_dump`).
2. Lea los cambios de la versión (`git log`). Si cambió el esquema de la base, revise [BASE_DE_DATOS.md, sección 8](BASE_DE_DATOS.md#8-cambiar-el-esquema): **las tablas existentes no se modifican solas**, salvo las migraciones que el propio servidor aplica al arrancar (la versión 2 del esquema agrega sola la columna `lecturas.fuente` en SQLite, con el log `db_migrada`, y en PostgreSQL).
3. Actualice el código y las dependencias:
   ```bash
   git pull
   npm ci --omit=dev
   ```
   Compare `.env.example` con su `.env` por si hay variables nuevas.
4. Reinicie (cerrar y abrir `iniciar.cmd`, `nssm restart PoliClima`, `sudo systemctl restart poli-clima` o `docker compose up -d --build`).
5. Repita las pruebas 1 a 5 de la sección 8.

**Volver a la versión anterior:** `git checkout <commit-anterior>`, `npm ci --omit=dev` y reiniciar. Si la versión nueva había cambiado el esquema, restaure también el respaldo del paso 1.

## 10. Problemas frecuentes al desplegar

| Síntoma | Causa | Solución |
|---|---|---|
| `Cannot find module '.../postgres.mjs'` (o `weatherlink-api.mjs`) | Se copiaron los archivos a mano y faltó uno de los módulos que importa `server.mjs` | Copiar todos los archivos de la sección 1. |
| `node:sqlite no está disponible` | Node anterior a 22.13 (a veces solo para la cuenta del servicio) | Instalar Node 24 LTS; en el servicio, usar la ruta completa a ese `node.exe`. |
| `falta el paquete pg` | Hay `DATABASE_URL` pero no se ejecutó `npm ci` | `npm ci --omit=dev` en la carpeta del proyecto. |
| El servicio arranca pero el histórico da 403 "no está configurado" y no se conecta a PostgreSQL | El servicio no está leyendo el `.env` | Arrancar con `--env-file=.env` (NSSM) o poner las variables en `EnvironmentFile` (systemd) o `environment:` (Docker). |
| `/api/weather` da 502 y el log dice `ENOTFOUND` o `ETIMEDOUT` | El equipo no sale a `www.weatherlink.com` | Pedir a redes que permitan ese dominio por HTTPS. |
| Desde otro equipo no abre la página | Firewall de Windows, o `HOST=127.0.0.1` | Regla de firewall (sección 2, paso 6); `HOST=0.0.0.0` si no hay proxy delante. |
| `EADDRINUSE` | Otro programa (u otra copia de Poli Clima) usa el puerto | Cambiar `PORT` en `.env`, o detener la otra copia. |
| `pg_restore` falla con "already exists" | Poli Clima arrancó antes de restaurar y creó las tablas | Borrar y volver a crear la base vacía, restaurar, y solo entonces arrancar. |

Para lo que pasa con el servicio ya en marcha: [OPERACION.md, sección 6](OPERACION.md#6-cuando-algo-falla).
