export interface PageRequest {
  number: number;
  size: number;
}

export function pageWindow(total: number, request: PageRequest) {
  const pages = Math.max(1, Math.ceil(total / request.size));
  const number = Math.min(Math.max(1, request.number), pages);
  const start = (number - 1) * request.size;
  return { number, pages, start, end: Math.min(start + request.size, total), total };
}

export type PageWindow = ReturnType<typeof pageWindow>;
