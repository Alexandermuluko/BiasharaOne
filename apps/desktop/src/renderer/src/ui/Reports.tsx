import { useEffect, useState, type FormEvent } from 'react';
import type { LocalAuditLog, LocalFinancialSummary, LocalSalesAnalytics } from '../../../preload/index.js';

function formatKes(minorUnits: number): string {
  return `KES ${(minorUnits / 100).toLocaleString('en-KE', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
}

function nairobiCalendarDate(date: Date): Date {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find(part => part.type === type)?.value);
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day')));
}

function toNairobiBoundary(date: Date): string {
  return new Date(date.getTime() - 3 * 60 * 60 * 1000).toISOString();
}

function dateRangeFor(preset: string): { from: string; to: string } {
  const today = nairobiCalendarDate(new Date());
  const start = new Date(today);
  const end = new Date(today);
  const shiftDays = (date: Date, amount: number) => date.setUTCDate(date.getUTCDate() + amount);
  const startOfMonth = (date: Date) => date.setUTCDate(1);
  const shiftMonths = (date: Date, amount: number) => date.setUTCMonth(date.getUTCMonth() + amount);

  if (preset === 'yesterday') shiftDays(start, -1), shiftDays(end, -1);
  else if (preset === '7days') shiftDays(start, -6);
  else if (preset === '30days') shiftDays(start, -29);
  else if (preset === 'currentWeek' || preset === 'previousWeek') {
    const daysSinceMonday = (today.getUTCDay() + 6) % 7;
    shiftDays(start, -daysSinceMonday);
    if (preset === 'previousWeek') shiftDays(start, -7);
    end.setTime(start.getTime());
    if (preset === 'currentWeek') end.setTime(today.getTime());
    else shiftDays(end, 6);
  } else if (preset === 'month') startOfMonth(start);
  else if (preset === 'previousMonth') {
    startOfMonth(start);
    shiftMonths(start, -1);
    startOfMonth(end);
    shiftDays(end, -1);
  } else if (preset === 'last3months' || preset === 'last6months' || preset === 'last12months') {
    startOfMonth(start);
    shiftMonths(start, preset === 'last3months' ? -2 : preset === 'last6months' ? -5 : -11);
  } else if (preset === 'currentYear') {
    start.setUTCMonth(0, 1);
  } else if (preset === 'previousYear') {
    start.setUTCMonth(0, 1);
    start.setUTCFullYear(start.getUTCFullYear() - 1);
    end.setUTCMonth(0, 1);
    shiftDays(end, -1);
  }

  const exclusiveEnd = new Date(end);
  shiftDays(exclusiveEnd, 1);
  return { from: toNairobiBoundary(start), to: toNairobiBoundary(exclusiveEnd) };
}

export default function Reports({ apiOnline, canRead, branchIds }: { apiOnline: boolean; canRead: boolean; branchIds: string[] }) {
  const [preset, setPreset] = useState('today');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [granularity, setGranularity] = useState<'day' | 'week' | 'month' | 'year'>('day');
  const [branchId, setBranchId] = useState(branchIds[0] ?? '');
  const [productSearch, setProductSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [performanceFilter, setPerformanceFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'quantity' | 'revenue' | 'price' | 'margin'>('quantity');
  const [summary, setSummary] = useState<LocalFinancialSummary | null>(null);
  const [analytics, setAnalytics] = useState<LocalSalesAnalytics | null>(null);
  const [auditLogs, setAuditLogs] = useState<LocalAuditLog[]>([]);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  async function load(nextPreset = preset, nextBranchId = branchId) {
    if (!apiOnline || !canRead) return;
    let range: { from: string; to: string };
    if (nextPreset === 'custom') {
      if (!customFrom || !customTo) {
        setMessage('Choose both a start and end date.');
        return;
      }
      if (customFrom > customTo) {
        setMessage('The start date must be on or before the end date.');
        return;
      }
      const exclusiveEnd = new Date(`${customTo}T00:00:00+03:00`);
      exclusiveEnd.setUTCDate(exclusiveEnd.getUTCDate() + 1);
      range = {
        from: new Date(`${customFrom}T00:00:00+03:00`).toISOString(),
        to: exclusiveEnd.toISOString()
      };
    } else {
      range = dateRangeFor(nextPreset);
    }
    setLoading(true);
    setMessage('');
    try {
      const [result, analyticsResult, auditResult] = await Promise.allSettled([
        window.biasharaOne.getFinancialSummary(range.from, range.to, nextBranchId || undefined),
        window.biasharaOne.getSalesAnalytics({
          ...range,
          granularity,
          ...(productSearch ? { search: productSearch } : {}),
          ...(categoryFilter ? { categoryName: categoryFilter } : {}),
          ...(nextBranchId ? { branchId: nextBranchId } : {})
        }),
        window.biasharaOne.listAuditLogs(range.from, range.to, 100, nextBranchId || undefined)
      ]);
      if (result.status === 'fulfilled') setSummary(result.value.data);
      else {
        setSummary(null);
        setMessage(result.reason instanceof Error ? result.reason.message : 'The report could not be loaded.');
      }
      if (analyticsResult.status === 'fulfilled') setAnalytics(analyticsResult.value.data);
      else {
        setAnalytics(null);
        setMessage(analyticsResult.reason instanceof Error ? analyticsResult.reason.message : 'Product analytics could not be loaded.');
      }
      if (auditResult.status === 'fulfilled') setAuditLogs(auditResult.value.data);
      else setAuditLogs([]);
    } catch (error) {
      setSummary(null);
      setAnalytics(null);
      setMessage(error instanceof Error ? error.message : 'The report could not be loaded.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!branchIds.includes(branchId)) setBranchId(branchIds[0] ?? '');
    void load('today', branchIds.includes(branchId) ? branchId : branchIds[0] ?? '');
  }, [apiOnline, canRead, branchIds, branchId]);

  function submit(event: FormEvent) {
    event.preventDefault();
    void load(preset);
  }

  function exportCsv() {
    if (!summary && !analytics) return;
    const rows: string[][] = [
      ['Metric', 'Value'],
    ];
    if (summary) rows.push(
      ['Transactions', String(summary.totalTransactions)],
      ['Average transaction', String(summary.averageTransactionMinor)],
      ['Items sold', String(summary.itemsSold)],
      ['Refunded transactions', String(summary.refundedTransactions)],
      ['Gross sales before discounts', String(summary.grossSalesMinor)],
      ['Sales after discounts', String(summary.totalSalesMinor)],
      ['Net sales after refunds', String(summary.netSalesMinor)],
      ['Discounts', String(summary.discountsMinor)],
      ['Tax collected', String(summary.taxMinor)],
      ['Cash collected', String(summary.cashCollectedMinor)],
      ['Confirmed M-Pesa', String(summary.mpesaCollectedMinor)],
      ['Customer credit sales', String(summary.creditSalesMinor)],
      ['Customer repayments', String(summary.customerRepaymentsMinor)],
      ['Outstanding customer balances', String(summary.outstandingCustomerMinor)],
      ['Pending payment allocations', String(summary.pendingPaymentMinor)],
      ['Failed payment allocations', String(summary.failedPaymentMinor)]
    );
    if (analytics) {
      rows.push(
        ['Comparison: current net sales', String(analytics.comparison.currentNetSalesMinor)],
        ['Comparison: previous net sales', String(analytics.comparison.previousNetSalesMinor)],
        ['Comparison: growth percent', String(analytics.comparison.growthPercent ?? 'Unavailable')],
        ['Product performance', 'Quantity sold', 'Quantity returned', 'Net quantity', 'Gross sales minor', 'Discounts minor', 'Refunds minor', 'Net sales minor', 'Average selling price minor', 'Gross margin minor', 'Category']
      );
      for (const product of sortedProducts) {
        rows.push([
          product.name, String(product.quantitySold), String(product.quantityReturned),
          String(product.netQuantity), String(product.grossSalesMinor), String(product.discountsMinor), String(product.refundsMinor),
          String(product.netSalesMinor), String(product.averageSellingPriceMinor ?? ''),
          String(product.grossMarginMinor ?? 'Unavailable'), product.categoryName ?? 'Uncategorized'
        ]);
      }
      rows.push(['Category performance', 'Products', 'Quantity sold', 'Quantity returned', 'Discounts minor', 'Net sales minor']);
      for (const category of analytics.categories) {
        rows.push([category.categoryName, String(category.productCount), String(category.quantitySold), String(category.quantityReturned), String(category.discountsMinor), String(category.netSalesMinor)]);
      }
      rows.push(['Sales trend', 'Transactions', 'Quantity sold', 'Quantity returned', 'Gross sales minor', 'Discounts minor', 'Refunds minor', 'Net sales minor', 'Cash collected minor', 'Confirmed M-Pesa minor']);
      for (const trend of analytics.trends) {
        rows.push([trend.periodStart, String(trend.transactionCount), String(trend.quantitySold), String(trend.quantityReturned), String(trend.grossSalesMinor), String(trend.discountsMinor), String(trend.refundsMinor), String(trend.netSalesMinor), String(trend.cashCollectedMinor), String(trend.mpesaCollectedMinor)]);
      }
      rows.push(['Branch performance', 'Net sales minor', 'Transactions', 'Cash collected minor', 'Confirmed M-Pesa minor']);
      for (const branch of analytics.branchPerformance) {
        rows.push([branch.branchName, String(branch.netSalesMinor), String(branch.transactionCount), String(branch.cashCollectedMinor), String(branch.mpesaCollectedMinor)]);
      }
    }
    const csv = rows.map(row => row.map(value => `"${value.replaceAll('"', '""')}"`).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    const dateFrom = summary?.dateFrom ?? analytics?.dateFrom;
    if (!dateFrom) return;
    anchor.download = `biasharaone-report-${new Date(dateFrom).toISOString().slice(0, 10)}.csv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  const metrics = summary ? [
    ['Gross sales before discounts', formatKes(summary.grossSalesMinor)],
    ['Sales after discounts', formatKes(summary.totalSalesMinor)],
    ['Net sales after refunds', formatKes(summary.netSalesMinor)],
    ['Completed transactions', String(summary.totalTransactions)],
    ['Average transaction', formatKes(summary.averageTransactionMinor)],
    ['Items sold', String(summary.itemsSold)],
    ['Refunded transactions', String(summary.refundedTransactions)],
    ['Discounts', formatKes(summary.discountsMinor)],
    ['Tax collected', formatKes(summary.taxMinor)],
    ['Cash collected', formatKes(summary.cashCollectedMinor)],
    ['Confirmed M-Pesa', formatKes(summary.mpesaCollectedMinor)],
    ['Customer credit sales', formatKes(summary.creditSalesMinor)],
    ['Customer repayments', formatKes(summary.customerRepaymentsMinor)],
    ['Outstanding customer balances', formatKes(summary.outstandingCustomerMinor)],
    ['Pending payments', formatKes(summary.pendingPaymentMinor)],
    ['Failed payments', formatKes(summary.failedPaymentMinor)]
  ] : [];
  const sortedProducts = (analytics?.products ?? [])
    .filter(product => performanceFilter === 'all' || product.performance === performanceFilter)
    .sort((left, right) => {
      if (sortBy === 'revenue') return right.netSalesMinor - left.netSalesMinor;
      if (sortBy === 'price') return (right.averageSellingPriceMinor ?? -1) - (left.averageSellingPriceMinor ?? -1);
      if (sortBy === 'margin') return (right.grossMarginMinor ?? -Infinity) - (left.grossMarginMinor ?? -Infinity);
      return right.netQuantity - left.netQuantity;
    });
  const chartValues = summary ? [
    { label: 'Gross sales', amount: summary.grossSalesMinor, color: 'sales' },
    { label: 'Net sales', amount: summary.netSalesMinor, color: 'net' },
    { label: 'Refunds', amount: summary.refundsMinor, color: 'refunds' },
    { label: 'Cash collected', amount: summary.cashCollectedMinor, color: 'cash' },
    { label: 'Confirmed M-Pesa', amount: summary.mpesaCollectedMinor, color: 'mpesa' },
    { label: 'Credit sales', amount: summary.creditSalesMinor, color: 'credit' }
  ] : [];
  const chartMaximum = Math.max(1, ...chartValues.map(item => item.amount));
  const performanceLabels: Record<string, string> = {
    all: 'All products',
    high: 'High selling',
    moderate: 'Moderate selling',
    low: 'Low selling',
    no_sales: 'No sales'
  };
  const trendMaximum = Math.max(1, ...(analytics?.trends.flatMap(point => [
    point.grossSalesMinor,
    point.discountsMinor,
    point.refundsMinor,
    point.netSalesMinor,
    point.cashCollectedMinor,
    point.mpesaCollectedMinor
  ]) ?? [0]));
  const trendPoints = analytics?.trends ?? [];
  const trendWidth = 900;
  const trendHeight = 220;
  const trendBase = 190;
  const trendScale = trendMaximum > 0 ? 160 / trendMaximum : 0;
  const trendGroupWidth = trendPoints.length ? trendWidth / trendPoints.length : trendWidth;

  return <section className="workspace-grid reports-grid">
    <article className="panel">
      <div className="panel-heading">
        <div><p className="panel-eyebrow">BUSINESS REPORTS</p><h2>Sales and product analytics</h2></div>
        <div className="button-row">
          <button type="button" className="secondary-button" disabled={!summary && !analytics} onClick={exportCsv}>Export CSV</button>
          <button type="button" className="secondary-button" disabled={!summary && !analytics} onClick={() => window.print()}>Print / Save PDF</button>
        </div>
      </div>
      <form className="product-form receiving-form" onSubmit={submit}>
        <label>Period
          <select value={preset} onChange={event => setPreset(event.target.value)}>
            <option value="today">Today</option>
            <option value="yesterday">Yesterday</option>
            <option value="7days">Last 7 days</option>
            <option value="30days">Last 30 days</option>
            <option value="currentWeek">Current week</option>
            <option value="previousWeek">Previous week</option>
            <option value="month">Current month</option>
            <option value="previousMonth">Previous month</option>
            <option value="last3months">Last 3 months</option>
            <option value="last6months">Last 6 months</option>
            <option value="currentYear">Current year</option>
            <option value="previousYear">Previous year</option>
            <option value="last12months">Last 12 months</option>
            <option value="custom">Custom date range</option>
          </select>
        </label>
        <label>Branch
          <select value={branchId} onChange={event => setBranchId(event.target.value)}>
            {(analytics?.branchPerformance.length ? analytics.branchPerformance : branchIds.map(id => ({
              branchId: id,
              branchName: `Branch ${id.slice(0, 8)}`,
              netSalesMinor: 0,
              transactionCount: 0,
              cashCollectedMinor: 0,
              mpesaCollectedMinor: 0
            }))).map(branch => <option value={branch.branchId} key={branch.branchId}>{branch.branchName}</option>)}
          </select>
        </label>
        <label>Trend grouping
          <select value={granularity} onChange={event => setGranularity(event.target.value as typeof granularity)}>
            <option value="day">Daily</option><option value="week">Weekly</option>
            <option value="month">Monthly</option><option value="year">Annual</option>
          </select>
        </label>
        {preset === 'custom' && <>
          <label>From<input type="date" value={customFrom} onChange={event => setCustomFrom(event.target.value)} /></label>
          <label>To<input type="date" value={customTo} onChange={event => setCustomTo(event.target.value)} /></label>
        </>}
        <label>Search products<input value={productSearch} onChange={event => setProductSearch(event.target.value)} placeholder="Name or SKU" maxLength={100} /></label>
        <label>Category
          <select value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)}>
            <option value="">All categories</option>
            {(analytics?.categories ?? []).map(category => <option key={category.categoryName} value={category.categoryName}>{category.categoryName}</option>)}
          </select>
        </label>
        <button type="submit" className="primary-button" disabled={!apiOnline || !canRead || loading}>
          {loading ? 'Loading…' : 'Load report'}
        </button>
      </form>
      <p className="form-message" role="status">{message}</p>
      {!canRead && <p className="field-help">Your role does not have permission to view sales reports.</p>}
      {summary && <div className="report-metrics">
        {metrics.map(([label, value]) => <div className="report-metric" key={label}>
          <span>{label}</span><strong>{value}</strong>
        </div>)}
      </div>}
      {summary && <p className="field-help">Gross sales are before discounts. Sales after discounts and net sales after refunds are tax-inclusive; tax is also shown separately. Collections include confirmed payments only, less confirmed reversals. Credit and repayments are separate. Net sales are not profit.</p>}
      {summary && <section className="report-chart" aria-labelledby="report-chart-title">
        <div className="report-chart-heading">
          <div><p className="panel-eyebrow">COLLECTIONS & SALES</p><h3 id="report-chart-title">Financial overview</h3></div>
          <small>Amounts in KES</small>
        </div>
        {chartValues.some(item => item.amount > 0) ? <div className="report-chart-plot" role="img" aria-label="Vertical bar chart comparing gross and net sales, refunds, and confirmed payment methods">
          <div className="report-chart-y-axis" aria-hidden="true">
            <span>{formatKes(chartMaximum)}</span>
            <span>{formatKes(Math.round(chartMaximum / 2))}</span>
            <span>KES 0</span>
          </div>
          <div className="report-chart-columns">
            {chartValues.map(item => {
              const percentage = Math.round((item.amount / chartMaximum) * 100);
              return <div className="report-chart-column" key={item.label}>
                <strong className="report-chart-value">{formatKes(item.amount)}</strong>
                <div className="report-chart-bar-area">
                  <div
                    className={`report-chart-bar chart-${item.color}`}
                    style={{ height: `${percentage}%` }}
                    title={`${item.label}: ${formatKes(item.amount)}`}
                  />
                </div>
                <span className="report-chart-label">{item.label}</span>
              </div>;
            })}
          </div>
        </div> : <p className="field-help">No financial activity was recorded for this period.</p>}
      </section>}
      {summary && <>
        {!summary.inventoryMetricsAvailable && <p className="field-help">Inventory stock movements are not included in this summary.</p>}
        {!summary.purchasingMetricsAvailable && <p className="field-help">Purchasing metrics are not included in this summary.</p>}
      </>}
      {analytics && <section className="analytics-section">
        <div className="panel-heading">
          <div><p className="panel-eyebrow">PERIOD COMPARISON</p><h3>{analytics.branchName}</h3></div>
          <span className="analytics-growth">
            {analytics.comparison.growthPercent === null
              ? 'Growth unavailable (previous sales were zero)'
              : `${analytics.comparison.growthPercent > 0 ? '+' : ''}${analytics.comparison.growthPercent.toFixed(2)}% net sales`}
          </span>
        </div>
        <div className="analytics-comparison">
          <div><span>Current net sales</span><strong>{formatKes(analytics.comparison.currentNetSalesMinor)}</strong></div>
          <div><span>Previous equal-length period</span><strong>{formatKes(analytics.comparison.previousNetSalesMinor)}</strong></div>
          <div><span>Transactions</span><strong>{analytics.comparison.currentTransactions} vs {analytics.comparison.previousTransactions}</strong></div>
        </div>
      </section>}
      {analytics && <section className="analytics-section">
        <div className="report-chart-heading">
          <div><p className="panel-eyebrow">PERIOD OVER PERIOD</p><h3>Sales, refunds and confirmed collections</h3></div>
          <small>{analytics.granularity} · {analytics.trends.length} periods · Africa/Nairobi</small>
        </div>
        {trendPoints.length ? <>
          <div className="trend-chart-scroll">
            <svg className="trend-chart" viewBox={`0 0 ${trendWidth} ${trendHeight}`} role="img" aria-label="Vertical trend chart for gross sales, discounts, refunds, net sales, cash and confirmed M-Pesa collections">
              <line x1="0" y1="30" x2={trendWidth} y2="30" />
              <line x1="0" y1="110" x2={trendWidth} y2="110" />
              <line x1="0" y1={trendBase} x2={trendWidth} y2={trendBase} className="trend-baseline" />
              {trendPoints.map((point, index) => {
                const values = [
                  { value: point.grossSalesMinor, color: '#2f7650', title: 'Gross sales' },
                  { value: point.discountsMinor, color: '#b28b42', title: 'Discounts' },
                  { value: point.refundsMinor, color: '#cf725e', title: 'Refunds' },
                  { value: point.netSalesMinor, color: '#4a9b70', title: 'Net sales' },
                  { value: point.cashCollectedMinor, color: '#43799b', title: 'Confirmed cash' },
                  { value: point.mpesaCollectedMinor, color: '#81a94d', title: 'Confirmed M-Pesa' }
                ];
                const x = index * trendGroupWidth + trendGroupWidth / 2;
                const barWidth = Math.max(0.7, Math.min(7, trendGroupWidth * 0.14));
                return <g key={point.periodStart}>
                  <title>{`${new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeZone: 'Africa/Nairobi' }).format(new Date(point.periodStart))}: ${point.transactionCount} transactions`}</title>
                  {values.map((entry, valueIndex) => {
                    const height = Math.abs(entry.value) * trendScale;
                    return <rect
                      key={entry.title}
                      x={x + (valueIndex - 2.5) * barWidth}
                      y={entry.value < 0 ? trendBase : trendBase - height}
                      width={barWidth}
                      height={height}
                      fill={entry.color}
                    >
                      <title>{`${entry.title}: ${formatKes(entry.value)}`}</title>
                    </rect>;
                  })}
                </g>;
              })}
            </svg>
          </div>
          <div className="trend-chart-labels">
            <span>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeZone: 'Africa/Nairobi' }).format(new Date(trendPoints[0]!.periodStart))}</span>
            <span>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeZone: 'Africa/Nairobi' }).format(new Date(trendPoints[trendPoints.length - 1]!.periodStart))}</span>
          </div>
          <div className="trend-chart-legend">
            <span><i className="chart-sales" />Gross sales</span><span><i className="chart-discounts" />Discounts</span><span><i className="chart-refunds" />Refunds</span>
            <span><i className="chart-net" />Net sales</span><span><i className="chart-cash" />Confirmed cash</span>
            <span><i className="chart-mpesa" />Confirmed M-Pesa</span>
          </div>
          <div className="table-wrap">
            <table className="product-table">
              <thead><tr><th>PERIOD</th><th>TRANSACTIONS</th><th>UNITS / RETURNS</th><th>GROSS SALES</th><th>DISCOUNTS</th><th>REFUNDS</th><th>NET SALES</th><th>CASH</th><th>CONFIRMED M-PESA</th></tr></thead>
              <tbody>{trendPoints.map(point => <tr key={point.periodStart}>
                <td>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeZone: 'Africa/Nairobi' }).format(new Date(point.periodStart))}</td>
                <td>{point.transactionCount}</td><td>{point.quantitySold} / {point.quantityReturned}</td>
                <td>{formatKes(point.grossSalesMinor)}</td><td>{formatKes(point.discountsMinor)}</td><td>{formatKes(point.refundsMinor)}</td><td>{formatKes(point.netSalesMinor)}</td>
                <td>{formatKes(point.cashCollectedMinor)}</td><td>{formatKes(point.mpesaCollectedMinor)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </> : <p className="field-help">No sales, refunds or confirmed collections were recorded in this period.</p>}
      </section>}
      {analytics && <section className="analytics-section">
        <div className="report-chart-heading">
          <div><p className="panel-eyebrow">PRODUCT RANKING</p><h3>Product performance</h3></div>
          <div className="analytics-table-controls">
            <label>Show<select value={performanceFilter} onChange={event => setPerformanceFilter(event.target.value)}>
              {Object.entries(performanceLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </select></label>
            <label>Rank by<select value={sortBy} onChange={event => setSortBy(event.target.value as typeof sortBy)}>
              <option value="quantity">Net quantity sold</option><option value="revenue">Net sales revenue</option>
              <option value="price">Average selling price</option><option value="margin">Gross margin</option>
            </select></label>
          </div>
        </div>
        <p className="field-help">High = top 25% by refund-adjusted quantity among products sold; moderate = middle 50%; low = bottom 25%. Products with zero sales are listed separately. Ties use percentile rank; rankings use only this branch and date range.</p>
        <div className="table-wrap">
          <table className="product-table">
            <thead><tr><th>PRODUCT</th><th>CATEGORY</th><th>RANK GROUP</th><th>SOLD / RETURNED</th><th>NET UNITS</th><th>GROSS SALES</th><th>DISCOUNTS</th><th>REFUNDS</th><th>NET SALES</th><th>AVG SELLING PRICE</th><th>GROSS MARGIN</th></tr></thead>
            <tbody>{sortedProducts.map(product => <tr key={product.productId}>
              <td><strong>{product.name}</strong>{product.sku && <small className="analytics-sku">{product.sku}</small>}</td>
              <td>{product.categoryName ?? 'Uncategorized'}</td>
              <td>{performanceLabels[product.performance]}</td>
              <td>{product.quantitySold} / {product.quantityReturned}</td><td>{product.netQuantity}</td>
              <td>{formatKes(product.grossSalesMinor)}</td><td>{formatKes(product.discountsMinor)}</td><td>{formatKes(product.refundsMinor)}</td><td>{formatKes(product.netSalesMinor)}</td>
              <td>{product.averageSellingPriceMinor === null ? '—' : formatKes(product.averageSellingPriceMinor)}</td>
              <td>{product.grossMarginMinor === null ? 'Unavailable' : formatKes(product.grossMarginMinor)}</td>
            </tr>)}</tbody>
          </table>
          {!sortedProducts.length && <p className="field-help">No products match the selected filters.</p>}
        </div>
      </section>}
      {analytics && <section className="analytics-section">
        <div className="report-chart-heading"><div><p className="panel-eyebrow">CATEGORY PERFORMANCE</p><h3>Sales by category</h3></div></div>
        <div className="table-wrap">
          <table className="product-table">
            <thead><tr><th>CATEGORY</th><th>PRODUCTS</th><th>SOLD / RETURNED</th><th>DISCOUNTS</th><th>NET SALES</th></tr></thead>
            <tbody>{analytics.categories.map(category => <tr key={category.categoryName}>
              <td>{category.categoryName}</td><td>{category.productCount}</td>
              <td>{category.quantitySold} / {category.quantityReturned}</td><td>{formatKes(category.discountsMinor)}</td><td>{formatKes(category.netSalesMinor)}</td>
            </tr>)}</tbody>
          </table>
          {!analytics.categories.length && <p className="field-help">No category totals are available for this period.</p>}
        </div>
      </section>}
      {analytics && <section className="analytics-section">
        <div className="report-chart-heading"><div><p className="panel-eyebrow">BRANCH COMPARISON</p><h3>Performance by authorized branch</h3></div></div>
        <div className="table-wrap">
          <table className="product-table">
            <thead><tr><th>BRANCH</th><th>TRANSACTIONS</th><th>NET SALES</th><th>CONFIRMED CASH</th><th>CONFIRMED M-PESA</th></tr></thead>
            <tbody>{analytics.branchPerformance.map(branch => <tr key={branch.branchId}>
              <td>{branch.branchName}</td><td>{branch.transactionCount}</td><td>{formatKes(branch.netSalesMinor)}</td>
              <td>{formatKes(branch.cashCollectedMinor)}</td><td>{formatKes(branch.mpesaCollectedMinor)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </section>}
      {auditLogs.length > 0 && <div className="audit-log-section">
        <h3>Audit activity</h3>
        <div className="table-wrap">
          <table className="product-table">
            <thead><tr><th>TIME</th><th>ACTOR</th><th>ACTION</th><th>ENTITY</th><th>OUTCOME</th></tr></thead>
            <tbody>{auditLogs.map(log => <tr key={log.id}>
              <td>{new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Nairobi' }).format(new Date(log.createdAt))}</td>
              <td>{log.actorId}</td><td>{log.action}</td><td>{log.entityType}{log.entityId ? ` · ${log.entityId}` : ''}</td><td>{log.outcome}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </div>}
    </article>
  </section>;
}
