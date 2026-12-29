export default function PageLoad({ label = "翻开手账" }: { label?: string }) {
  return (
    <div className="page-load" role="status">
      <div className="load-track" aria-hidden="true">
        <span className="cat stroll" />
        <i />
      </div>
      <span>{label}</span>
      <div aria-hidden="true" className="paper-lines">
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
