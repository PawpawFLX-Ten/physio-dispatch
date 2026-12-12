// 共用 24px 线框。图标只负责图形，按钮保留自己的文字或可访问名称。
const paths = {
  back: "m15 5-7 7 7 7",
  next: "m9 5 7 7-7 7",
  down: "m6 9 6 6 6-6",
  add: "M12 4v16M4 12h16",
  minus: "M4 12h16",
  close: "M5 5l14 14M19 5 5 19",
  check: "m4 12 5 5L20 6",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5.3 5 5",
  list: "M9 5h12M9 12h12M9 19h12M3 5h.8M3 12h.8M3 19h.8",
  book: "M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14",
  undo: "M4 10h11a6 6 0 0 1 0 12h-4M4 10l6-6M4 10l6 6",
  play: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0ZM10 8l6 4-6 4Z",
  pause: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0ZM10 8v8M14 8v8",
  edit: "M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20l-5 1 1-5ZM14 6l4 4",
  trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
  fit: "M3 8V4h5m8 0h5v4m0 8v4h-5m-8 0H3v-4",
  up: "M12 20V4m-6 6 6-6 6 6",
  moveDown: "M12 4v16m-6-6 6 6 6-6",
  lengthen: "M2 12h20M7 7l-5 5 5 5m10-10 5 5-5 5",
  shorten: "M1 12h8M4 7l5 5-5 5m19-5h-8m5-5-5 5 5 5",
}

export function Icon({ name, size = 20 }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  )
}
