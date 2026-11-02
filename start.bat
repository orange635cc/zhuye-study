@echo off
cd /d "%~dp0"
set "APP=dist\三书共读-win32-x64\三书共读.exe"
if exist "%APP%" (
  start "" "%APP%"
  exit /b 0
)
echo [!] 没找到打包好的应用：%APP%
if exist "node_modules\electron" (
  echo [*] 用开发模式启动桌面窗口...
  call npx electron .
  exit /b 0
)
echo [*] 回退到浏览器模式：http://127.0.0.1:5177
start "" http://127.0.0.1:5177
node server.js
