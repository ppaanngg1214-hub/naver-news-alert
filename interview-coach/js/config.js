// Static configuration for SPEECH & INTERVIEW COACH HUD.
// Question presets, Korean filler / hedge lexicons and answer-structure signals.

export const APP_NAME = 'SPEECH & INTERVIEW COACH';
export const APP_SHORT = '면접·스피치 코치 HUD';
export const STORAGE_KEYS = {
  history: 'interview-coach:history:v1',
  byokKey: 'interview-coach:openai-key:v1',
  byokModel: 'interview-coach:model:v1',
};

export const LOW_CONF = 0.78;      // STT confidence below this = "AI가 헷갈린 발음/단어"
export const RATE_MIN = 260;       // syllables / minute (comfortable Korean presentation pace)
export const RATE_MAX = 360;
export const SAMPLE_DT = 0.25;     // telemetry sampling interval (seconds)

export const QUESTIONS = [
  {
    id: 'intro',
    label: '1분 자기소개',
    text: '1분 동안 자기소개를 해주세요.',
    targetSec: 60,
    tip: '결론(한 줄 정체성) → 핵심 경험·수치 1~2개 → 직무 연결 순서가 가장 강합니다.',
  },
  {
    id: 'motivation',
    label: '지원 동기',
    text: '우리 회사에 지원한 동기가 무엇인가요?',
    targetSec: 60,
    tip: '지원 동기 → 관련 경험(수치) → 입사 후 만들고 싶은 변화 순으로 말해 보세요.',
  },
  {
    id: 'conflict',
    label: '갈등 해결 경험',
    text: '팀 또는 조직에서 갈등을 해결했던 경험을 말씀해 주세요.',
    targetSec: 80,
    tip: '상황 → 나의 행동(대화·기준) → 결과 → 배운 점(STAR)으로 구성하세요.',
  },
  {
    id: 'failure',
    label: '실패·위기 극복',
    text: '가장 큰 실패나 위기를 극복했던 경험을 말해 주세요.',
    targetSec: 80,
    tip: '실패를 숨기지 말고 원인 → 대응 → 수치 변화 → 재발 방지 순으로 정리하세요.',
  },
  {
    id: 'strength',
    label: '강점과 약점',
    text: '본인의 강점과 약점을 말씀해 주세요.',
    targetSec: 60,
    tip: '강점은 사례 1개+수치로, 약점은 개선 행동으로 닫아야 신뢰가 생깁니다.',
  },
  {
    id: 'issue',
    label: '최근 관심 이슈',
    text: '최근에 가장 관심 있게 본 이슈와 본인의 의견을 말씀해 주세요.',
    targetSec: 80,
    tip: '현상 요약 → 쟁점 → 내 의견(근거 포함) → 직무 연관성 순으로 말하세요.',
  },
  {
    id: 'free',
    label: '자유 스피치',
    text: '자유롭게 스피치 연습을 해보세요.',
    targetSec: 60,
    tip: '질문을 직접 고쳐 쓸 수 있어요. 발표·면접 예상 질문을 그대로 넣어 보세요.',
  },
];

export const CUSTOM_TARGET_SEC = 60;

// 구어 습관어(추임새/군더더기) — 공백으로 분리된 토큰과 정확히 일치할 때만 카운트합니다.
export const FILLER_WORDS = [
  '음', '어', '아', '그', '저', '에', '뭐', '약간', '진짜', '좀', '사실', '솔직히',
  '있잖아', '있잖아요', '뭐랄까', '뭐랄까요', '그러니까', '그니까', '뭔가', '막', '되게', '그냥', '이제',
];

// 길게 늘인 감탄사(음~~, 어..., 그...)도 추임새로 잡습니다.
export const FILLER_ELONG_RE = /^(?:음+|어+|아+|그+|으+)$/;

// 추정·확신 부족 표현 (자유 어조 지표)
export const HEDGE_PATTERNS = [
  { label: '아마', source: '아마(?:도)?' },
  { label: '글쎄', source: '글쎄(?:요)?' },
  { label: '잘 모르겠', source: '잘\\s*모르겠' },
  { label: '~것 같다', source: '것\\s*같(?:습|아|어|네|은|다는)' },
  { label: '~거 같다', source: '거\\s*같(?:아|아요|습니다|네요)' },
  { label: '~수 있다고 생각', source: '수\\s*있다고\\s*생각' },
  { label: '~일 수도', source: '일\\s*수(?:도)?\\s*있' },
  { label: '최선을 다하겠', source: '최선을?\\s*다하겠' },
  { label: '노력하겠', source: '노력하겠' },
  { label: '어쩌면', source: '어쩌면' },
];

// 결론을 먼저 말하는 "두괄식" 신호
export const CONCLUSION_MARKERS = [
  '핵심은', '결론적으로', '결론부터', '한 줄로', '한마디로', '요약하면', '정리하면',
  '가장 중요한 것은', '가장 중요한 건', '첫 번째는', '첫째는', '답은', '포인트는', '본질은',
];

// STAR / PREP 구조 접속 신호
export const STRUCTURE_MARKERS = {
  situation: ['당시', '당시에', '상황에서', '최근에는', '초기에는', '프로젝트에서', '팀에서', '운영하던', '일하던'],
  action: ['그래서', '그 후', '이후', '먼저', '제가 직접', '직접', '도입', '제안', '정리해', '정리했', '실행', '시작했', '관찰', '해결하기 위해', '개선'],
  result: ['그 결과', '결과적으로', '덕분에', '줄였', '줄었', '늘었', '개선됐', '달성했', '성과', '절반으로', '단축', '향상'],
  takeaway: ['배우게', '배웠', '깨달았', '느꼈', '교훈', '경험이', '되겠습니다', '하겠습니다', '기여하', '앞으로'],
};

export const NUMBER_UNITS = '%|％|배|건|명|개|회|시간|분|초|일|주|개월|년|원|만원|억|만|천|pt|점|곳|팀|번|차';

// 반복어 계산에서 제외할 기능어
export const STOPWORDS = [
  '저는', '제가', '그리고', '하지만', '그래서', '이번', '그런', '이런', '저런', '있습니다', '합니다',
  '했습니다', '이렇게', '그렇게', '저렇게', '때문', '위해', '대한', '통해', '에서', '으로', '에게',
  '있어요', '했어요', '해요', '니다', '습니다', '하는', '있는', '되는', '같은', '그것', '이것', '저것',
];

export const MODE_LABEL = {
  idle: 'IDLE',
  demo: 'DEMO SIM',
  camera: 'CAMERA LIVE',
  video: 'VIDEO FILE',
};
