// A button's words as the landing page writes them: "[ Get started ]", the brackets not read out.
export function Bracketed({ children }: { children: string }) {
  return (
    <>
      <span aria-hidden="true">[&nbsp;</span>
      {children}
      <span aria-hidden="true">&nbsp;]</span>
    </>
  );
}
