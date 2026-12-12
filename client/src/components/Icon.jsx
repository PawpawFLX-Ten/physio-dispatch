// 共用 24px 线框。图标只负责图形，按钮保留自己的文字或可访问名称。
const paths = {
  back: "m15 5-7 7 7 7",
  next: "m9 5 7 7-7 7",
  down: "m6 9 6 6 6-6",
  add: "M12 4v16M4 12h16",
  minus: "M4 12h16",
  close: "M5 5l14 14M19 5 5 19",
  more: "M4 12h.1M12 12h.1M20 12h.1",
  check: "m4 12 5 5L20 6",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5.3 5 5",
  settings: "m9.4 3 .5-1h4.2l.9 2.7 2.1 1.2 2.8-.5L22 9l-1.9 2v2L22 15l-2.1 3.6-2.8-.5-2.1 1.2-.9 2.7H9.9L9 19.3l-2.1-1.2-2.8.5L2 15l1.9-2v-2L2 9l2.1-3.6 2.8.5L9 4.7 9.4 3ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z",
  team: "M12.5 7.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM2 20v-1.5A4.5 4.5 0 0 1 6.5 14h4a4.5 4.5 0 0 1 4.5 4.5V20M16 4a4 4 0 0 1 0 7.5M18 14a5 5 0 0 1 4 5v1",
  invite: "M13 7.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1m3-14v6m-3-3h6",
  list: "M9 5h12M9 12h12M9 19h12M3 5h.8M3 12h.8M3 19h.8",
  pin: "M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0Zm-5 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  book: "M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Zm-13-3a3.1 3.1 0 1 1 5 2.5c-1.4.9-2 1.2-2 2.4M12 17h.01",
  flag: "M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0",
  reset: "M3 11a9 9 0 1 1 2 7M3 4v7h7",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.2",
}

export function Icon({ name, size = 20 }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth={name === "more" ? 3.6 : 1.8} strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  )
}

export function EmptyPlan({ complete }) {
  return (
    <svg className="empty-plan" aria-hidden="true" viewBox="0 0 172 136" width="172" height="136" fill="none">
      <ellipse cx="86" cy="116" rx="58" ry="5" fill="currentColor" opacity=".08" />
      <circle cx="86" cy="67" r="57" fill="currentColor" opacity=".055" />
      <g stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
        <path opacity=".38" d="M19 70h10M24 65v10m113-43h13m-6.5-6.5v13M35 28v.2M152 88v.2" />
        <g transform="rotate(-9 83 68)">
          <rect x="49" y="25" width="70" height="86" rx="10" fill="var(--card)" />
          <rect x="49" y="25" width="70" height="86" rx="10" fill="currentColor" opacity=".13" />
          <rect x="57" y="32" width="54" height="71" rx="5" fill="var(--card)" stroke="none" />
          <rect x="70" y="20" width="28" height="13" rx="5" fill="currentColor" />
          <path d="M78 20a6 6 0 0 1 12 0M65 54l3 3 5-6M65 70l3 3 5-6M80 54h20m-20 16h15m-30 16h21" />
        </g>
        <circle cx="115" cy="94" r="22" fill="currentColor" stroke="var(--card)" strokeWidth="4" />
        <path d={complete ? "m105 94 7 7 13-14" : "M106 94h18m-9-9v18"} stroke="white" strokeWidth="3.5" />
      </g>
    </svg>
  )
}
