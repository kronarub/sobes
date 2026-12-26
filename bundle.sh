set -eu
npm install --no-save --ignore-scripts playwright-core@1.55.0 esbuild@0.25.12 trystero@0.21.0
echo 'export { joinRoom } from "trystero/mqtt"' | ./node_modules/.bin/esbuild --bundle --format=esm --minify --outfile=backup.mjs
