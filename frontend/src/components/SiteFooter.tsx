export default function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <img src="/mit-lockup.svg" alt="Massachusetts Institute of Technology" width="3330" height="260" />
        <nav aria-label="Footer">
          <a href="/terms">Community Guidelines</a>
          <a href="/privacy">Privacy</a>
          <a href="/?page=help">Help</a>
          <a href="/?page=faq">FAQ</a>
        </nav>
        <small>Made by AppDev@MIT</small>
      </div>
    </footer>
  );
}
