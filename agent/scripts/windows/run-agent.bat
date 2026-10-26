@echo off
rem Keeps the agent running: if it exits (crash, USB unplugged at a bad moment), restart it.
cd /d "%~dp0..\.."
rem write log lines as they happen (Python buffers output that goes to a file)
set PYTHONUNBUFFERED=1
:loop
echo [%date% %time%] starting agent >> logs\agent.log
.venv\Scripts\python -m greenhill_agent run >> logs\agent.log 2>&1
echo [%date% %time%] agent exited with code %errorlevel%, restarting in 5 s >> logs\agent.log
timeout /t 5 /nobreak >nul
goto loop
