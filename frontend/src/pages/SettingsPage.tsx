import { useEffect, useState } from "react";
import WalletPage from "./WalletPage";

type SettingsTab = "personalization" | "customization" | "payment";
const tabs: { id: SettingsTab; label: string }[] = [
  { id: "personalization", label: "Personalization" },
  { id: "customization", label: "Customization" },
  { id: "payment", label: "Payment" },
];

export default function SettingsPage({ initialTab = "personalization" }: { initialTab?: SettingsTab }) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [darkMode, setDarkMode] = useState(() => document.documentElement.dataset.theme === "dark");

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? "dark" : "light";
    localStorage.setItem("sidequest-theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  return <main className="min-h-[calc(100dvh-64px)] bg-[#F7F9F9] px-5 py-8 sm:px-8">
    <section className="mx-auto max-w-5xl">
      <div className="grid gap-6 md:grid-cols-[200px_minmax(0,1fr)] md:gap-8">
        <nav aria-label="Settings sections" className="grid content-start gap-1 border-b border-[#BED8D4] pb-4 md:border-b-0 md:border-r md:pb-0 md:pr-4">
          {tabs.map(item => <button key={item.id} type="button" aria-current={tab === item.id ? "page" : undefined} onClick={() => setTab(item.id)} className={`w-full rounded-md border-l-4 px-4 py-3 text-left text-sm font-bold transition sm:text-base ${tab === item.id ? "border-[#2081C3] bg-[#E5F1F3] text-[#08679e]" : "border-transparent text-slate-600 hover:bg-[#EAF3F2] hover:text-[#102A3A]"}`}>{item.label}</button>)}
        </nav>
        <div className="min-w-0">
        {tab === "payment" ? <WalletPage /> : tab === "customization" ? <section className="rounded-xl border border-[#BED8D4] bg-white p-6">
          <h2 className="text-xl font-bold">Customization</h2>
          <p className="mt-2 text-sm text-slate-600">Choose how SideQuest looks on this device.</p>
          <div className="mt-6 flex items-center justify-between gap-4 rounded-lg border border-[#BED8D4] bg-[#F7F9F9] p-4">
            <div>
              <h3 className="font-semibold">Dark mode</h3>
              <p className="mt-1 text-sm text-slate-600">Use a darker color theme across SideQuest.</p>
            </div>
            <button type="button" role="switch" aria-label="Dark mode" aria-checked={darkMode} onClick={() => setDarkMode(enabled => !enabled)} className={`relative h-7 w-12 shrink-0 rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2081C3] ${darkMode ? "bg-[#08679e]" : "bg-slate-300"}`}>
              <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-transform ${darkMode ? "translate-x-6" : "translate-x-1"}`} />
            </button>
          </div>
        </section> : <section className="rounded-xl border border-[#BED8D4] bg-white p-6">
          <h2 className="text-xl font-bold">Personalization</h2>
          <p className="mt-2 text-sm text-slate-600">Personal account preferences will be managed here.</p>
        </section>}
        </div>
      </div>
    </section>
  </main>;
}
