@echo off
setlocal
if not defined npm_node_execpath (
  echo npm_node_execpath is missing. Run this command through npm run dev.
  exit /b 1
)
"%npm_node_execpath%" "%~dp0node_modules\concurrently\dist\bin\concurrently.js" -n API,DESKTOP -c blue,green "npm run dev -w @biasharaone/api" "npm run dev -w @biasharaone/desktop" %*
exit /b %errorlevel%
