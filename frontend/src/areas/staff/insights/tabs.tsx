// The sections of Insights as tabs: one row that scrolls sideways on a phone (.iv-tabs in app/ui/insights.css), each tab a 48px
// target that keeps the width of its words (issue #1364). Apart from the page so the layout check can draw it alone.

export function InsightsTabs({ tabs, tab, onTab }: { tabs: readonly { key: string; label: string }[]; tab: string; onTab: (key: string) => void }) {
  return (
    <div className="iv-tabs iv-noprint" role="tablist" aria-label="Insights sections" data-tour="insights-tabs">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          role="tab"
          aria-selected={tab === t.key}
          className={tab === t.key ? 'iv-tab iv-tab-on' : 'iv-tab'}
          onClick={() => onTab(t.key)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
