import React from 'react';

const paths = {
  home: <><path d="M3 11.5 12 4l9 7.5" /><path d="M5.5 10v10h13V10" /></>,
  sales: <><path d="M5 3h14v18l-2.5-1.6L14 21l-2-1.6L10 21l-2.5-1.6L5 21z" /><path d="M9 8h6M9 12h6" /></>,
  stock: <><path d="M21 8 12 3 3 8v8l9 5 9-5z" /><path d="m3 8 9 5 9-5M12 13v8" /></>,
  customers: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.6a6.5 6.5 0 0 1 3.5 5.4" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  back: <path d="m15 5-7 7 7 7" />,
  next: <path d="m9 5 7 7-7 7" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
  check: <path d="m5 13 4 4L19 7" />,
  alert: <><path d="M12 4 2.8 20h18.4z" /><path d="M12 10v4M12 17v.01" /></>,
  payment: <><rect x="2.5" y="6" width="19" height="12" rx="2" /><circle cx="12" cy="12" r="2.6" /><path d="M6 12h.01M18 12h.01" /></>,
  purchase: <><path d="M2 6h12v10H2zM14 9.5h4l3.5 3.5v3H14z" /><circle cx="6.5" cy="17.5" r="2" /><circle cx="17" cy="17.5" r="2" /></>,
  supplier: <><path d="M3 21V9l6 4V9l6 4V4h6v17z" /><path d="M8 17h.01M12.5 17h.01M17 17h.01" /></>,
  book: <><path d="M5 4.5A1.5 1.5 0 0 1 6.500 3H19v18H6.500A1.500 1.500 0 0 1 5 19.500z" /><path d="M9 3v18M12.500 8h3.500M12.500 12h3.500" /></>,
  report: <><path d="M4 20V4M4 20h16" /><path d="M8.500 16v-4M13 16V8M17.500 16v-6" /></>,
  note: <><path d="M6 3h8l5 5v13H6z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>,
  warehouse: <><path d="M3 21V9l9-5 9 5v12" /><path d="M7 21v-8h10v8M7 17h10" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
  history: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3.500 2" /></>,
  logout: <><path d="M10 4H5v16h5" /><path d="M14 8l4 4-4 4M18 12H9" /></>,
  phone: <path d="M5 3h4l1.500 5-2.500 1.500a12 12 0 0 0 6.500 6.500L16 13.500l5 1.500v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z" />,
  message: <path d="M4 20l1.300-4A8 8 0 1 1 8.500 19z" />,
  share: <><path d="M12 15V3M8 6.500 12 3l4 3.500" /><path d="M6 11H5v10h14V11h-1" /></>,
  download: <><path d="M12 3v12M8 11.5 12 15l4-3.5" /><path d="M4 17v4h16v-4" /></>,
  trash: <><path d="M4 7h16M9 7V4h6v3" /><path d="M6 7l1 14h10l1-14M10 11v6M14 11v6" /></>,
  edit: <path d="M4 20l1-4.500L16.500 4 20 7.500 8.500 19z" />,
};

export function Icon({ name, size = 22 }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
