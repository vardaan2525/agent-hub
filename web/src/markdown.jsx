// Links open outside the app, and pictures become links so a reply cannot load anything by itself.
export const markdownParts = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
  img: ({ src, alt }) => <a href={src} target="_blank" rel="noreferrer">{alt || src}</a>,
};
