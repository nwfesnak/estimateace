'use client';

/** Profile → "Live online material prices" toggle (default OFF). Shared by the page and the preview harness. */
import {
  LIVE_PRICES_BUTTON_HINT,
  LIVE_PRICES_SETTING_HELP,
  LIVE_PRICES_SETTING_LABEL,
} from '@/lib/live-materials-shared';

export function LiveMaterialPricesSetting({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="border rounded-xl p-4 bg-gray-50 mb-4" data-testid="live-material-prices-setting">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="font-semibold">💰 {LIVE_PRICES_SETTING_LABEL}</p>
          <p className="text-sm text-gray-500">{LIVE_PRICES_SETTING_HELP}</p>
        </div>
        <label className="relative inline-flex items-center cursor-pointer shrink-0">
          <input
            type="checkbox"
            data-testid="live-material-prices-toggle"
            aria-label={LIVE_PRICES_SETTING_LABEL}
            checked={checked}
            onChange={(e) => onChange(e.target.checked)}
            className="sr-only peer"
          />
          <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none peer-focus:ring-2 peer-focus:ring-[#10b981] rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[#10b981]"></div>
        </label>
      </div>
    </div>
  );
}

/** Small line under "💰 AI Price Quote (Online Data)" when live prices are on. */
export function LivePricesButtonHint() {
  return (
    <p className="-mt-0.5 text-center text-[11px] font-medium text-amber-800" data-testid="ai-quote-live-hint">
      {LIVE_PRICES_BUTTON_HINT}
    </p>
  );
}
