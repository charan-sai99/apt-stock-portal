@echo off
setlocal
title Update APT Stock Portal
cd /d "%~dp0"
echo Close the "APT Stock Portal" window first if it is running.
echo.

where git >nul 2>nul
if errorlevel 1 (
  echo Git is not installed. Install it from https://git-scm.com and run this again.
  pause
  exit /b 1
)
for /f "delims=" %%b in ('git rev-parse --abbrev-ref HEAD') do set BRANCH=%%b
echo Getting the latest version of branch "%BRANCH%" from GitHub...
git pull
if errorlevel 1 goto :fail

echo.
echo Installing packages...
call npm install
if errorlevel 1 goto :fail

echo.
echo Building...
call npm run build
if errorlevel 1 goto :fail

echo.
echo Updated. Start the portal with start-portal.bat.
echo If this update included a new file in supabase\migrations, run it in the Supabase SQL editor first.
pause
goto :eof

:fail
echo.
echo The update stopped (see the messages above). Fix the problem and run this again.
pause
exit /b 1
