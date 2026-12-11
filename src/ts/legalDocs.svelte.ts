export type LegalDocType = 'terms' | 'privacy' | 'license';

export const ANDROID_RISU_APP_NAME = 'Android RisuAI';
export const ANDROID_RISU_PACKAGE_ID = 'org.androidrisuai.app';
export const ANDROID_RISU_LEGAL_EFFECTIVE_DATE = '2026-12-11';

// Optional external URL overrides (e.g., GitHub Pages or repository links)
export const ANDROID_RISU_TERMS_URL: string =
    (import.meta.env.VITE_ANDROID_RISU_TERMS_URL as string | undefined)?.trim() || '';
export const ANDROID_RISU_PRIVACY_URL: string =
    (import.meta.env.VITE_ANDROID_RISU_PRIVACY_URL as string | undefined)?.trim() || '';

// Upstream RisuAI (Sionyw) & PocketRisu official URLs
export const ORIGINAL_RISU_TERMS_URL = 'https://account.sionyw.com/terms';
export const ORIGINAL_RISU_PRIVACY_URL = 'https://account.sionyw.com/privacy';
export const UPSTREAM_RISU_GITHUB_URL = 'https://github.com/kwaroran/RisuAI';
export const ORIGINAL_RISU_PATREON_URL = 'https://www.patreon.com/RisuAI';
export const POCKETRISU_GITHUB_URL = 'https://github.com/PocketRisu/PocketRisu';

export interface LegalDocSection {
    heading: string;
    paragraphs: string[];
}

export interface LegalDocContent {
    title: string;
    subtitle: string;
    sections: LegalDocSection[];
}

export const legalDocModalStore = $state<{
    open: boolean;
    doc: LegalDocType;
}>({
    open: false,
    doc: 'terms',
});

export function openLegalDocument(doc: LegalDocType) {
    legalDocModalStore.doc = doc;
    legalDocModalStore.open = true;
}

export function closeLegalDocument() {
    legalDocModalStore.open = false;
}

export const LEGAL_DOCUMENTS: Record<LegalDocType, { ko: LegalDocContent; en: LegalDocContent }> = {
    terms: {
        ko: {
            title: 'Android RisuAI 이용약관',
            subtitle: `시행일: ${ANDROID_RISU_LEGAL_EFFECTIVE_DATE} · 비공식 오픈소스 안드로이드 포크 (GPL-3.0)`,
            sections: [
                {
                    heading: '1. 원작자 존중 · 출처 명시 및 비공식 포크 안내',
                    paragraphs: [
                        'Android RisuAI는 Kwaroran 및 RisuAI 커뮤니티 기여자분들이 개발한 오픈소스 프로젝트 RisuAI(GNU GPL v3.0, https://github.com/kwaroran/RisuAI)의 방대한 핵심 엔진과 기반 위에 안드로이드 모바일 사용성을 더해 빌드한 비공식 포크입니다. 훌륭한 소프트웨어를 자유 소프트웨어로 공개해 주신 원작자 Kwaroran님과 모든 기여자분들께 깊은 존경과 감사를 표합니다.',
                        '또한 모바일 환경에서의 편의를 높여 주는 주요 UX 구성(고아 미디어·데이터 정리, 채팅 일괄 삭제, 디스플레이 테마/CSS 프리셋 및 화면 분리, 챗봇 설정 화면 분리, 추가 에셋 갤러리 뷰어 등)은 오픈소스 프로젝트 PocketRisu(https://github.com/PocketRisu/PocketRisu)의 뛰어난 설계와 아이디어에서 깊은 영감을 받아 참고·구현하였습니다. 모바일 리스 생태계를 발전시켜 주신 PocketRisu 제작자 및 기여자분들께도 진심으로 감사드립니다.',
                        '본 포크는 원본 프로젝트의 권리와 공로를 전적으로 존중하며, 원본 RisuAI(Kwaroran / Sionyw) 또는 PocketRisu와 공식적인 제휴·보증 관계가 없는 독립 배포판입니다. 원작자분들께 불필요한 부담이 가지 않도록, 본 앱의 안드로이드 패키징 및 수정 기능과 관련된 오류나 문의는 원본 프로젝트가 아닌 본 포크 저장소로 전달해 주시기 바랍니다. 원본 RisuAI와 PocketRisu 공식 프로젝트에도 많은 관심과 응원을 부탁드립니다.',
                    ],
                },
                {
                    heading: '2. 오픈소스 라이선스 (GNU GPL v3.0)',
                    paragraphs: [
                        'Android RisuAI는 원작자의 라이선스 정신을 존중하여 원본과 동일하게 GNU General Public License v3.0(GPL-3.0) 라이선스로 배포되며, 수정된 전체 소스코드가 함께 공개됩니다.',
                        '사용자는 GPL-3.0 조건을 준수하는 범위 내에서 본 소프트웨어의 소스코드를 자유롭게 열람, 수정, 재배포할 수 있습니다.',
                    ],
                },
                {
                    heading: '3. 사용자의 책임 및 외부 AI API 이용',
                    paragraphs: [
                        'Android RisuAI는 로컬 기기에서 동작하는 AI 프론트엔드 클라이언트입니다. 사용자가 직접 입력·연동하는 외부 AI API(OpenAI, Anthropic, Google 등)의 API 키 관리, 과금, 콘텐츠 규정 준수는 전적으로 사용자 본인의 책임입니다.',
                        '사용자는 거주 국가 및 관련 법령(저작권법, 개인정보 보호법, AI 관련 법령 등)을 준수하여 본 앱을 사용해야 하며, 불법 콘텐츠 생성·유포 등 위법한 목적으로 사용해서는 안 됩니다.',
                    ],
                },
                {
                    heading: '4. 원본 RisuAI(Sionyw) 서비스 연동 시 별도 약관 적용',
                    paragraphs: [
                        '본 앱에서 Risu Account 로그인, 계정 동기화, Risu Realm(캐릭터 허브 조회·다운로드·업로드) 등 원본 RisuAI/Sionyw 서버와 통신하는 선택 기능을 사용하는 경우, 해당 서비스에 대해서는 원본 운영자의 서비스 이용약관(https://account.sionyw.com/terms) 및 개인정보 처리방침(https://account.sionyw.com/privacy)이 별도로 적용됩니다.',
                    ],
                },
                {
                    heading: '5. 보증의 부인 및 책임의 제한',
                    paragraphs: [
                        '본 소프트웨어는 GPL-3.0 제15조 및 제16조에 따라 어떠한 명시적 또는 묵시적 보증 없이 "있는 그대로(AS-IS)" 제공됩니다.',
                        '배포자 및 기여자는 본 앱의 사용 또는 사용 불가로 인해 발생하는 데이터 손실, 기기 오류, 제3자 API 비용 발생, 기타 직·간접적 손해에 대해 법령이 허용하는 최대 범위 내에서 책임을 지지 않습니다. 중요한 채팅 및 캐릭터 데이터는 정기적으로 로컬 백업하시기 바랍니다.',
                    ],
                },
            ],
        },
        en: {
            title: 'Android RisuAI Terms of Service',
            subtitle: `Effective Date: ${ANDROID_RISU_LEGAL_EFFECTIVE_DATE} · Unofficial Open-Source Android Fork (GPL-3.0)`,
            sections: [
                {
                    heading: '1. Upstream Attribution, Respect & Unofficial Fork Notice',
                    paragraphs: [
                        'Android RisuAI is an unofficial Android fork built upon the core engine and foundation of RisuAI (GNU GPL v3.0, https://github.com/kwaroran/RisuAI), created by Kwaroran and the RisuAI contributors. We express our sincere gratitude and respect to Kwaroran and all upstream contributors for building and sharing RisuAI as free open-source software.',
                        'Key mobile UX workflows in this fork — including orphan media/data cleanup, bulk message deletion, display theme/CSS presets and split display settings, split chat-bot settings, and the additional assets gallery viewer — were deeply inspired by the thoughtful design of PocketRisu (https://github.com/PocketRisu/PocketRisu). We are equally grateful to the creators and contributors of PocketRisu for pioneering these mobile experiences.',
                        'This fork fully respects the authorship and contributions of both upstream projects and is not officially affiliated with, endorsed by, or maintained by Kwaroran, Sionyw, or the PocketRisu team. To avoid burdening upstream maintainers, please report issues related to Android packaging or fork modifications to this fork\'s repository rather than upstream. We encourage users to visit, star, and support both original RisuAI and PocketRisu.',
                    ],
                },
                {
                    heading: '2. Open-Source License (GNU GPL v3.0)',
                    paragraphs: [
                        'In full respect of the upstream license, Android RisuAI is distributed under the GNU General Public License v3.0 (GPL-3.0) with its complete corresponding modified source code made publicly available.',
                    ],
                },
                {
                    heading: '3. User Responsibilities & Third-Party AI APIs',
                    paragraphs: [
                        'Android RisuAI operates as an on-device AI frontend client. You are solely responsible for managing your API keys, third-party API usage fees, generated content, and compliance with applicable laws and third-party provider terms.',
                    ],
                },
                {
                    heading: '4. Original RisuAI (Sionyw) Services',
                    paragraphs: [
                        'Optional features that connect to upstream RisuAI / Sionyw infrastructure (such as Risu Account login/sync and Risu Realm) are governed separately by the original RisuAI Terms of Service (https://account.sionyw.com/terms) and Privacy Policy (https://account.sionyw.com/privacy).',
                    ],
                },
                {
                    heading: '5. Disclaimer of Warranty & Limitation of Liability',
                    paragraphs: [
                        'Pursuant to Sections 15 and 16 of the GNU GPL v3.0, this software is provided "AS IS" without warranty of any kind. Distributors and contributors shall not be liable for any data loss, API charges, or indirect/consequential damages arising from use of the app. Please back up your local data regularly.',
                    ],
                },
            ],
        },
    },
    privacy: {
        ko: {
            title: 'Android RisuAI 개인정보 처리방침',
            subtitle: `시행일: ${ANDROID_RISU_LEGAL_EFFECTIVE_DATE} · 로컬 온디바이스 클라이언트 (자체 수집 없음)`,
            sections: [
                {
                    heading: '1. 개인정보 수집 및 저장 방식 (자체 서버 수집 없음)',
                    paragraphs: [
                        'Android RisuAI 및 본 포크의 배포자는 사용자의 개인정보, 채팅 기록, 캐릭터 카드, 에셋, 플러그인, API 키 등 어떠한 사용자 데이터도 자체 서버로 수집·저장·전송하지 않습니다.',
                        '앱 내에서 생성·가져오기한 모든 데이터는 사용자의 안드로이드 기기 내부 저장소(WebView IndexedDB 및 앱 전용 로컬 파일 캐시)에만 저장됩니다.',
                    ],
                },
                {
                    heading: '2. 기기 권한 사용 안내',
                    paragraphs: [
                        '네트워크(INTERNET / ACCESS_NETWORK_STATE): 사용자가 설정한 외부 AI API 호출, 플러그인/리소스 불러오기, 선택적 RisuAI 온라인 서비스 연결에 사용됩니다.',
                        '파일 선택 및 다운로드(MediaStore / 시스템 파일 선택기): 사용자가 직접 캐릭터 카드, 백업, 프리셋, 모듈, 채팅 로그를 가져오거나 기기 다운로드 폴더에 저장할 때만 사용되며, 사용자의 명시적 조작 없이 기기 파일을 읽지 않습니다.',
                    ],
                },
                {
                    heading: '3. 제3자 서비스 및 원본 RisuAI 서비스로의 데이터 전송',
                    paragraphs: [
                        '사용자가 직접 API 키와 엔드포인트를 입력해 AI 채팅·번역·이미지 생성 등을 요청하는 경우, 해당 요청 데이터는 기기에서 사용자가 지정한 제3자 AI 서비스 제공사(OpenAI, Anthropic, Google, OpenRouter 등)로 직접 전송되며 해당 제공사의 개인정보 처리방침이 적용됩니다.',
                        '사용자가 선택적으로 Risu Account 로그인, 동기화, Risu Realm 기능을 이용하는 경우, 원본 RisuAI/Sionyw 서버로 데이터가 전송되며 원본 개인정보 처리방침(https://account.sionyw.com/privacy)이 적용됩니다.',
                    ],
                },
                {
                    heading: '4. 사용자 데이터의 보관 및 삭제',
                    paragraphs: [
                        '모든 데이터는 사용자 기기에만 보관되므로, 앱 내 삭제·초기화 기능을 사용하거나 안드로이드 설정에서 앱 데이터 삭제 또는 앱 제거를 실행하면 기기 내 데이터가 즉시 삭제됩니다.',
                    ],
                },
            ],
        },
        en: {
            title: 'Android RisuAI Privacy Policy',
            subtitle: `Effective Date: ${ANDROID_RISU_LEGAL_EFFECTIVE_DATE} · Local On-Device Client (Zero Telemetry)`,
            sections: [
                {
                    heading: '1. No Data Collection by This Fork',
                    paragraphs: [
                        'Android RisuAI and its distributor do not collect, store, track, or transmit any personal data, chat histories, character cards, assets, plugins, or API keys to any server operated by this fork.',
                        'All user data stays strictly on your Android device (local WebView storage and app-private cache).',
                    ],
                },
                {
                    heading: '2. Device Permissions',
                    paragraphs: [
                        'Network permissions (INTERNET, ACCESS_NETWORK_STATE) are used solely to communicate with user-configured AI APIs and optional online features.',
                        'File picker and MediaStore download access are triggered only when you explicitly import or export backups, character cards, presets, modules, plugins, or chat logs.',
                    ],
                },
                {
                    heading: '3. Third-Party & Original RisuAI Services',
                    paragraphs: [
                        'When you configure third-party AI APIs (e.g., OpenAI, Anthropic, Google), prompts and parameters are sent directly from your device to those providers under their respective privacy policies.',
                        'When you optionally use original RisuAI services (Risu Account login/sync or Risu Realm), data sent to RisuAI / Sionyw servers is governed by the original RisuAI Privacy Policy (https://account.sionyw.com/privacy).',
                    ],
                },
                {
                    heading: '4. Data Retention & Deletion',
                    paragraphs: [
                        'Because data is stored locally on your device, you remain in full control and may export or delete all data at any time via in-app controls or Android\'s system app storage settings.',
                    ],
                },
            ],
        },
    },
    license: {
        ko: {
            title: '오픈소스 라이선스 및 원작자 출처 고지',
            subtitle: 'GNU General Public License v3.0 (GPL-3.0)',
            sections: [
                {
                    heading: '1. 원본 프로젝트 — RisuAI (Kwaroran)',
                    paragraphs: [
                        'Copyright (C) 2024 Kwaroran (https://github.com/kwaroran/RisuAI)',
                        'Android RisuAI의 핵심 코드베이스와 아키텍처는 RisuAI(v2026.10.295, GNU GPL v3.0)를 기반으로 합니다. 훌륭한 오픈소스 AI 프론트엔드를 만들고 유지해 주시는 원작자 Kwaroran님과 모든 기여자분들께 깊은 감사를 전합니다.',
                    ],
                },
                {
                    heading: '2. 모바일 UX 참고 프로젝트 — PocketRisu',
                    paragraphs: [
                        'PocketRisu (https://github.com/PocketRisu/PocketRisu, GNU GPL v3.0)',
                        '고아 미디어·데이터 정리, 채팅 이전/이후 일괄 삭제, 디스플레이 테마/CSS 프리셋 및 화면 분리, 챗봇 설정 화면 분리, 캐릭터 추가 에셋 갤러리 뷰어 등 주요 모바일 UX 구성은 PocketRisu 제작자 및 기여자분들의 훌륭한 설계를 참고하여 구현하였습니다. 깊은 존중과 감사를 표합니다.',
                    ],
                },
                {
                    heading: '3. 본 포크의 수정 사항 및 GPL-3.0 준수',
                    paragraphs: [
                        '본 비공식 포크는 안드로이드 Capacitor 네이티브 패키징, 로컬 에셋 디스크 캐시 스트리밍, 시스템 바 인셋/핀치 줌 대응, 스트리밍 MediaStore 다운로드, 줄 번호 정렬 전체화면 코드 편집기 등의 안드로이드 전용 개선을 포함합니다.',
                        'GPL-3.0 전문은 저장소의 LICENSE 파일에 그대로 보존되어 있으며, 수정된 전체 소스코드 역시 GPL-3.0 라이선스로 공개됩니다.',
                    ],
                },
                {
                    heading: '4. 앱 아이콘 출처 고지 (Android 로봇)',
                    paragraphs: [
                        '앱 아이콘에 사용된 안드로이드 로봇 모티프는 Google이 제작 및 공유한 저작물을 기반으로 수정·재구성되었으며, Creative Commons 3.0 Attribution(CC BY 3.0) 라이선스 조건에 따라 사용되었습니다. (The Android robot is reproduced or modified from work created and shared by Google and used according to terms described in the Creative Commons 3.0 Attribution License.)',
                    ],
                },
            ],
        },
        en: {
            title: 'Open-Source License & Upstream Credits',
            subtitle: 'GNU General Public License v3.0 (GPL-3.0)',
            sections: [
                {
                    heading: '1. Original Project — RisuAI (Kwaroran)',
                    paragraphs: [
                        'Copyright (C) 2024 Kwaroran (https://github.com/kwaroran/RisuAI)',
                        'Android RisuAI is built directly upon the codebase and architecture of RisuAI (v2026.10.295, GNU GPL v3.0). Deepest thanks and respect to Kwaroran and all RisuAI contributors for creating and maintaining this project.',
                    ],
                },
                {
                    heading: '2. Mobile UX Inspiration — PocketRisu',
                    paragraphs: [
                        'PocketRisu (https://github.com/PocketRisu/PocketRisu, GNU GPL v3.0)',
                        'Major mobile UX enhancements — including orphan media/data cleanup, bulk chat deletion, theme/CSS presets and split display screens, split chat-bot settings, and the additional assets gallery viewer — were inspired by the work of the PocketRisu creators and contributors. Sincere appreciation for their innovation.',
                    ],
                },
                {
                    heading: '3. Fork Modifications & GPL-3.0 Compliance',
                    paragraphs: [
                        'This unofficial fork adds Android Capacitor native packaging, disk-cached asset streaming, edge-to-edge mobile layout support, streaming MediaStore downloads, and a fullscreen wrapped-line code editor.',
                        'The complete GPL-3.0 license text is preserved verbatim in LICENSE, and the full modified source code is distributed under GPL-3.0.',
                    ],
                },
                {
                    heading: '4. App Icon Attribution (Android Robot)',
                    paragraphs: [
                        'The Android robot motif used in the app icon is reproduced or modified from work created and shared by Google and used according to terms described in the Creative Commons 3.0 Attribution License (CC BY 3.0).',
                    ],
                },
            ],
        },
    },
};
