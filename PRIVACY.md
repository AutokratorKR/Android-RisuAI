# Android RisuAI 개인정보 처리방침 / Privacy Policy

**시행일 / Effective Date:** 2026-12-11  
**앱 이름 / App Name:** Android RisuAI  
**패키지 ID / Package ID:** `org.androidrisuai.app`

---

## 한국어 (Korean)

### 1. 개인정보 수집 및 저장 방식 (자체 서버 수집 없음)
`Android RisuAI` 및 본 포크의 배포자는 사용자의 개인정보, 채팅 기록, 캐릭터 카드, 에셋, 플러그인, API 키 등 **어떠한 사용자 데이터도 자체 서버로 수집·저장·전송하지 않습니다.**

앱 내에서 생성하거나 가져온 모든 데이터는 사용자의 안드로이드 기기 내부 저장소(WebView IndexedDB 및 앱 전용 로컬 캐시)에만 저장됩니다.

### 2. 기기 권한 사용 안내
- **네트워크 (`INTERNET`, `ACCESS_NETWORK_STATE`)**: 사용자가 직접 설정한 외부 AI API 호출, 플러그인/리소스 불러오기, 선택적 RisuAI 온라인 서비스 연결에 사용됩니다.
- **파일 선택 및 다운로드 (`MediaStore` / 시스템 파일 선택기)**: 사용자가 직접 캐릭터 카드, 백업, 프리셋, 모듈, 채팅 로그를 가져오거나 기기 다운로드 폴더에 저장할 때만 사용되며, 사용자의 명시적 조작 없이 기기 파일을 읽지 않습니다.

### 3. 제3자 서비스 및 원본 RisuAI 서비스로의 데이터 전송
- 사용자가 직접 API 키와 엔드포인트를 설정해 AI 채팅·번역·이미지 생성 등을 요청하는 경우, 요청 데이터는 기기에서 사용자가 지정한 제3자 AI 제공사(OpenAI, Anthropic, Google, OpenRouter 등)로 직접 전송되며 해당 제공사의 개인정보 처리방침이 적용됩니다.
- 사용자가 선택적으로 **Risu Account 로그인·동기화** 또는 **Risu Realm**을 이용하는 경우, 원본 RisuAI/Sionyw 서버로 데이터가 전송되며 원본 개인정보 처리방침(https://account.sionyw.com/privacy)이 적용됩니다.

### 4. 사용자 데이터의 보관 및 삭제
모든 데이터는 사용자 기기에만 보관되므로, 앱 내 삭제·초기화 기능을 이용하거나 안드로이드 기기 설정에서 앱 데이터 삭제 또는 앱 제거를 실행하면 즉시 삭제됩니다.

---

## English

### 1. Zero Data Collection by This Fork
`Android RisuAI` and its distributor **do not collect, store, track, or transmit** any personal data, chat histories, character cards, assets, plugins, or API keys to any server operated by this fork.

All data stays strictly on your Android device inside local WebView storage and app-private cache.

### 2. Device Permissions
- **Network (`INTERNET`, `ACCESS_NETWORK_STATE`)**: Used solely for user-configured third-party AI API requests and optional upstream online features.
- **File Picker & Downloads (`MediaStore` / Android system file chooser)**: Triggered only when you explicitly import or export backups, character cards, presets, modules, plugins, or chat logs.

### 3. Third-Party & Original RisuAI Services
- When you configure third-party AI APIs (e.g., OpenAI, Anthropic, Google), request payloads are sent directly from your device to those providers under their privacy policies.
- When you optionally use original RisuAI services (Risu Account login/sync or Risu Realm), data sent to RisuAI / Sionyw servers is governed by the original Privacy Policy (https://account.sionyw.com/privacy).

### 4. Data Retention & Deletion
Because all data resides locally on your device, you have full control to back up, clear, or uninstall the app and remove all stored data at any time.
