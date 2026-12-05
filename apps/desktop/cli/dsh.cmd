@echo off
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE=1"
if not defined DSH_HOME set "DSH_HOME=%APPDATA%\frondova\home"
rem Keep this file ASCII-only: cmd parses it in the ANSI codepage, so UTF-8
rem bytes here would corrupt parsing and any non-ASCII value would reach Node
rem as mojibake. Pass the ASCII system-layer name; apps/cli/src/brand.ts maps
rem it to the user-visible product name.
if not defined DSH_CLIENT_TITLE set "DSH_CLIENT_TITLE=Frondova"
if not defined DSH_WORKSPACE_BRAND_DIRECTORY set "DSH_WORKSPACE_BRAND_DIRECTORY=frondova"
"%~dp0..\..\..\..\Frondova.exe" --expose-internals "%~dp0..\..\..\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js" %*
exit /b %errorlevel%
