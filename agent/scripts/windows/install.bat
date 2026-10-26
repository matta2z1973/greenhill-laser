@echo off
rem One-time setup of the Greenhill Laser agent on the laser PC. Safe to run again (e.g. after
rem copying in a newer version): it reinstalls dependencies and refreshes the shortcuts.
setlocal
cd /d "%~dp0..\.."
echo Installing the Greenhill Laser agent in %CD%
echo.

rem PCs that ran the old Python 2.7 app often have PYTHONPATH/PYTHONHOME pointing into
rem C:\Python27, which breaks Python 3's pip ("No module named pip._internal"). Ignore them here.
if defined PYTHONPATH echo Note: ignoring PYTHONPATH=%PYTHONPATH% ^(left over from Python 2.7^)
if defined PYTHONHOME echo Note: ignoring PYTHONHOME=%PYTHONHOME% ^(left over from Python 2.7^)
set PYTHONPATH=
set PYTHONHOME=
set PYTHONNOUSERSITE=1

where py >nul 2>nul
if errorlevel 1 (
  echo Python 3 was not found. Install Python 3.12 or newer from https://www.python.org/downloads/
  echo and keep "py launcher" ticked. Python 2.7 for the old app can stay installed.
  pause
  exit /b 1
)
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 12) else 1)"
if errorlevel 1 (
  echo Python 3.12 or newer is needed. Found:
  py -3 --version
  pause
  exit /b 1
)

echo Using:
py -3 -c "import sys; print(' ', sys.version.split()[0], sys.executable)"

rem A failed earlier attempt can leave a .venv without a working pip: start it over.
if exist .venv (
  .venv\Scripts\python -m pip --version >nul 2>nul
  if errorlevel 1 (
    echo The existing .venv is broken ^(no working pip^); rebuilding it...
    rmdir /s /q .venv
  )
)
if not exist .venv (
  py -3 -m venv .venv || goto :failed
)
.venv\Scripts\python -m pip --version >nul 2>nul || .venv\Scripts\python -m ensurepip --upgrade || goto :failed
.venv\Scripts\python -m pip install --upgrade pip || goto :failed
.venv\Scripts\python -m pip install -e . || goto :failed

if not exist profile.local.json (
  copy profile.local.example.json profile.local.json >nul
  echo Created profile.local.json from the example: fill in the serial port and web queue login.
)

rem Shortcuts: Desktop (manual start) and Startup folder (starts at login).
set "TARGET=%CD%\scripts\windows\start-laser.bat"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$s = New-Object -ComObject WScript.Shell;" ^
  "foreach ($dir in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Startup'))) {" ^
  "  $l = $s.CreateShortcut((Join-Path $dir 'Greenhill Laser.lnk'));" ^
  "  $l.TargetPath = $env:TARGET; $l.WorkingDirectory = (Split-Path $env:TARGET); $l.WindowStyle = 7; $l.Save() }" || goto :failed

echo.
echo Checking the install...
.venv\Scripts\python -m greenhill_agent list-ports
echo.
echo Done. "Greenhill Laser" is on the Desktop and will start automatically at login.
pause
exit /b 0

:failed
echo.
echo Setup failed - see the messages above.
pause
exit /b 1
