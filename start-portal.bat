@echo off
setlocal
title APT Stock Portal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version from https://nodejs.org and run this again.
  pause
  exit /b 1
)
if not exist ".env.local" (
  echo The file .env.local is missing in %CD%
  echo Copy it here from your other computer. It holds the Supabase keys and is never stored on GitHub.
  pause
  exit /b 1
)
if not exist "node_modules\" (
  echo First start: installing packages. This takes a few minutes...
  call npm install
  if errorlevel 1 goto :fail
)
if not exist ".next\BUILD_ID" (
  echo Building the portal. This takes a minute or two...
  call npm run build
  if errorlevel 1 goto :fail
)

set PORT=3000
echo.
echo  ==========================================================
echo   APT Stock Portal
echo   On this computer:  http://localhost:%PORT%
node -e "const o=require('os').networkInterfaces();for(const k in o)for(const a of o[k])if(a.family==='IPv4'&&!a.internal&&!a.address.startsWith('169.254'))console.log('  Phones / other PCs on the same network:  http://'+a.address+':'+process.env.PORT)"
echo.
echo   Keep this window open. Close it to stop the portal.
echo  ==========================================================
echo.
start "" cmd /c "timeout /t 5 /nobreak >nul & start http://localhost:%PORT%"
call npm run start -- -H 0.0.0.0 -p %PORT%
goto :eof

:fail
echo.
echo Something went wrong (see the messages above).
pause
exit /b 1
