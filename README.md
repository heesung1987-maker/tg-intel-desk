# TG Intel Desk — 텔레그램 시장정보 트리 대시보드

텔레그램 **모든 대화방(채널·그룹·개인방)**의 시장 정보를 **GitHub Actions + Gemini AI (`gemini-2.5-flash`)**로 자동 수집·분류하여 트리 구조 대시보드로 누적 관리하는 프로젝트입니다.

- **PC 꺼져 있어도 자동 동작**: 매일 **오전 06:30 KST** 자동 실행 (`cron: '30 21 * * *'`)
- **필요할 때 원클릭 업데이트**: 회사 PC/스마트폰 대시보드 우측 상단 **`[🔄 지금 업데이트]`** 버튼으로 즉시 실행
- **증분 수집**: 최초 실행 시 **최근 7일치** 수집, 이후에는 **신규 메시지만** 빠르게 반영
- **안전장치 내장**: 텔레그램 공식 인증 알림(`777000`) 강제 제외 + OTP/API 키 자동 마스킹 + `config/sources.json` 제외 방 설정 지원

---

## 최초 1회 세팅 가이드 (개인 노트북 기준)

### 1단계. Python & Git 설치 (미설치 시)
PowerShell에서 아래 명령어로 설치할 수 있습니다:
```powershell
winget install Git.Git
winget install Python.Python.3.12
```
설치 후 터미널을 새로 열고 프로젝트 폴더에서 의존성을 설치합니다:
```powershell
pip install -r requirements.txt
```

---

### 2단계. 필수 키 2종 발급

#### ① 텔레그램 API 키 & 세션 문자열 (`TG_API_ID`, `TG_API_HASH`, `TG_SESSION`)
1. [https://my.telegram.org](https://my.telegram.org) 접속 → 전화번호 로그인 → **API development tools** → 앱 생성 후 `App api_id`, `App api_hash` 복사
2. 개인 노트북에서 세션 발급 스크립트 1회 실행:
   ```powershell
   python scripts/generate_session.py
   ```
3. 전화번호와 텔레그램 인증코드를 입력하면 출력되는 긴 문자열(`TG_SESSION`)을 복사해 둡니다.

#### ② Google Gemini API 키 (`GEMINI_API_KEY`)
1. [https://aistudio.google.com/apikey](https://aistudio.google.com/apikey) 접속 → **Create API key**로 무료 API 키 발급

---

### 3단계. GitHub 새 저장소 생성 및 푸시
1. GitHub에서 새 저장소 생성 (권장 이름: `tg-intel-desk`)
2. 프로젝트 폴더에서 푸시:
   ```powershell
   git init -b main
   git add .
   git commit -m "init: tg-intel-desk"
   git remote add origin https://github.com/heesung1987-maker/tg-intel-desk.git
   git push -u origin main
   ```

---

### 4단계. GitHub Secrets 등록 & GitHub Pages 활성화
1. GitHub 저장소 → **Settings → Secrets and variables → Actions → New repository secret**에서 아래 4개 등록:
   - `TG_API_ID`
   - `TG_API_HASH`
   - `TG_SESSION`
   - `GEMINI_API_KEY`
2. GitHub 저장소 → **Settings → Pages**:
   - **Source**: `Deploy from a branch`
   - **Branch**: `main` / 폴더: **`/docs`** 선택 후 **Save**
3. 약 1분 뒤 `https://heesung1987-maker.github.io/tg-intel-desk/` 접속 확인!

---

### 5단계. 대시보드 `[🔄 지금 업데이트]` 원클릭 버튼 연결 (선택)
회사 PC나 스마트폰 대시보드에서 버튼 한 번으로 업데이트를 시작하려면:
1. GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**
2. **Repository access**: `Only select repositories` → `tg-intel-desk` 선택
3. **Permissions → Repository permissions → Actions**: **`Read and write`**만 부여 후 생성
4. 대시보드 우측 상단 **`[⚙️ 설정]`**에 들어가 토큰을 저장 (브라우저 `localStorage`에만 보관되며 코드에 저장되지 않음)

---

## 특정 방 수집 제외하기
첫 업데이트 후 대시보드 **`[⚙️ 설정]`** 하단의 **스캔된 텔레그램 대화방 목록**에서 제외할 방의 ID를 클릭해 복사한 뒤, `config/sources.json`의 `exclude_dialog_ids` 배열에 추가해 커밋하면 다음 수집부터 제외됩니다.
