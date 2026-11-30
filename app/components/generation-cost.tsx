import { useUiTranslation } from "./ui-language-provider";
import { GenerationCost, GenerationUsageCost } from '../lib/desktop-bridge';

export function GenerationCostDetails({ cost }: { cost?: GenerationCost }) {
  const { t, language } = useUiTranslation();
  const details = cost?.details;
  if (!details) return null;
  return <div className="generation-cost-details">
    {details.budgetLimit !== null && <p className={details.blocked ? 'field-error' : ''} role={details.blocked ? 'alert' : undefined}>
      {t("单次预算")}{details.budgetLimit} {details.budgetCurrency}{details.blocked ? t(" · 已拦截") : t(" · 估算在预算内")}
    </p>}
    {details.reason && <p>{details.reason}</p>}
    <details><summary>{t("计价依据")}{details.resolution ? ` · ${details.resolution}` : ''}</summary>
      <p>{details.basis}</p>{details.formula && <p>{details.formula}</p>}
      {details.sourceUrl && <p><a href={details.sourceUrl} target="_blank" rel="noreferrer">{t("官方价格表")}</a> {t("· 核对于")}{details.checkedAt}</p>}
      <p>{t(details.notice)}</p>
      {details.budgetLimit !== null && <p>{t("预算按提交前估算校验，不能保证供应商的实际扣费上限。")}</p>}
    </details>
  </div>;
}

export function GenerationUsageReceipt({ billing }: { billing?: GenerationUsageCost }) {
  const { t, language } = useUiTranslation();
  if (!billing) return null;
  return <div className="generation-usage-receipt">
    <span>{billing.mode === 'calculated' && billing.amount !== null
      ? t("用量核算 {{value0}} {{value1}}", { value0: billing.amount.toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 4 }), value1: billing.currency }) : t("费用待核对")}
      {billing.completionTokens !== null ? ` · ${billing.completionTokens.toLocaleString(language)} Token` : ''}</span>
    <small>{t(billing.notice)}</small>
  </div>;
}
