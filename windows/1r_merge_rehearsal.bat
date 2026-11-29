@echo off
chcp 65001 > nul
rem 리허설용 정리: 앱 점검용(T) 기록을 실험처럼 정리해 분석 과정을 연습 (실제 실험에는 1_merge.bat 사용)
cd /d "%~dp0.."
where node > nul 2> nul || (echo [안내] Node.js가 없습니다. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요. & pause & exit /b 1)
if not exist "data\private\collected" mkdir "data\private\collected"
node cli\merge-results.mjs --in data\private\collected --out data\private --rehearsal
echo.
echo 결과 파일 위치: data\private  (앱 점검용 기록 표시가 붙습니다)
pause
