@echo off
chcp 65001 > nul
rem 3단계: 저장된 결과(results\private)와 조건표(data\private\labels.csv)로 평가표 만들기
cd /d "%~dp0.."
where node > nul 2> nul || (echo [안내] Node.js가 없습니다. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요. & pause & exit /b 1)
node cli\evaluate.mjs --results-dir results\private --labels data\private\labels.csv
echo.
echo 평가표 위치: results\private\evaluation.md
pause
