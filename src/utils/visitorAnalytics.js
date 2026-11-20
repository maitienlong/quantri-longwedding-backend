const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

const pad2 = (n) => String(n).padStart(2, '0');

const getVnDateKey = (date = new Date()) => {
    const vnDate = new Date(date.getTime() + VN_OFFSET_MS);
    const y = vnDate.getUTCFullYear();
    const m = pad2(vnDate.getUTCMonth() + 1);
    const d = pad2(vnDate.getUTCDate());
    return `${y}-${m}-${d}`;
};

const parseDateKeyUtc = (dateKey) => {
    const [y, m, d] = dateKey.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
};

const formatUtcDateKey = (utcDate) => {
    return `${utcDate.getUTCFullYear()}-${pad2(utcDate.getUTCMonth() + 1)}-${pad2(utcDate.getUTCDate())}`;
};

const shiftDateKey = (dateKey, deltaDays) => {
    const dt = parseDateKeyUtc(dateKey);
    dt.setUTCDate(dt.getUTCDate() + deltaDays);
    return formatUtcDateKey(dt);
};

const shiftMonthKey = (monthKey, deltaMonths) => {
    const [y, m] = monthKey.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}`;
};

const getDaysInMonth = (monthKey) => {
    const [y, m] = monthKey.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

const getWeekStartKey = (dateKey) => {
    const dt = parseDateKeyUtc(dateKey);
    const dayOfWeek = dt.getUTCDay(); // 0 = Sun, 1 = Mon, ...
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    dt.setUTCDate(dt.getUTCDate() + diffToMonday);
    return formatUtcDateKey(dt);
};

const formatDateShort = (dateKey) => {
    const [, m, d] = dateKey.split('-');
    return `${d}/${m}`;
};

const formatDateFull = (dateKey) => {
    const [y, m, d] = dateKey.split('-');
    return `${d}/${m}/${y}`;
};

const formatMonthLabel = (monthKey) => {
    const [y, m] = monthKey.split('-');
    return `T${Number(m)}/${y.slice(-2)}`;
};

const formatMonthFull = (monthKey) => {
    const [y, m] = monthKey.split('-');
    return `Tháng ${Number(m)}/${y}`;
};

const classifyDevice = (ua = '') => {
    const s = String(ua).toLowerCase();
    if (/ipad|tablet/.test(s)) return 'Tablet';
    if (/iphone|android|mobile|ios/.test(s) && !/ipad/.test(s)) return 'Mobile';
    return 'Desktop';
};

const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

/**
 * Tạo danh sách các khoảng thời gian (ngày / tuần / tháng) liên tục theo múi giờ Việt Nam (UTC+7).
 */
const buildAnalyticsBuckets = (granularity = 'day', options = {}, now = new Date()) => {
    const todayKey = getVnDateKey(now);
    const buckets = [];

    if (granularity === 'week') {
        const numWeeks = clamp(parseInt(options.range, 10) || 12, 1, 52);
        const currentMonday = getWeekStartKey(todayKey);
        const startMonday = shiftDateKey(currentMonday, -(numWeeks - 1) * 7);

        for (let i = 0; i < numWeeks; i++) {
            const weekStart = shiftDateKey(startMonday, i * 7);
            const weekEnd = shiftDateKey(weekStart, 6);
            buckets.push({
                key: weekStart,
                startDateKey: weekStart,
                endDateKey: weekEnd,
                label: `${formatDateShort(weekStart)}-${formatDateShort(weekEnd)}`,
                fullLabel: `Tuần ${formatDateFull(weekStart)} - ${formatDateFull(weekEnd)}`
            });
        }

        return {
            granularity: 'week',
            startDateKey: buckets[0].startDateKey,
            endDateKey: buckets[buckets.length - 1].endDateKey,
            buckets
        };
    }

    if (granularity === 'month') {
        const numMonths = clamp(parseInt(options.range, 10) || 12, 1, 24);
        const currentMonthKey = todayKey.slice(0, 7);
        const startMonthKey = shiftMonthKey(currentMonthKey, -(numMonths - 1));

        for (let i = 0; i < numMonths; i++) {
            const mKey = shiftMonthKey(startMonthKey, i);
            const daysCount = getDaysInMonth(mKey);
            buckets.push({
                key: mKey,
                startDateKey: `${mKey}-01`,
                endDateKey: `${mKey}-${pad2(daysCount)}`,
                label: formatMonthLabel(mKey),
                fullLabel: formatMonthFull(mKey)
            });
        }

        return {
            granularity: 'month',
            startDateKey: buckets[0].startDateKey,
            endDateKey: buckets[buckets.length - 1].endDateKey,
            buckets
        };
    }

    // Default: 'day'
    const monthParam = typeof options.month === 'string' && /^\d{4}-\d{2}$/.test(options.month)
        ? options.month
        : null;

    if (monthParam) {
        const daysCount = getDaysInMonth(monthParam);
        for (let d = 1; d <= daysCount; d++) {
            const dKey = `${monthParam}-${pad2(d)}`;
            buckets.push({
                key: dKey,
                startDateKey: dKey,
                endDateKey: dKey,
                label: formatDateShort(dKey),
                fullLabel: formatDateFull(dKey)
            });
        }
        return {
            granularity: 'day',
            startDateKey: buckets[0].startDateKey,
            endDateKey: buckets[buckets.length - 1].endDateKey,
            buckets
        };
    }

    const numDays = clamp(parseInt(options.range, 10) || 14, 1, 90);
    const startDateKey = shiftDateKey(todayKey, -(numDays - 1));

    for (let i = 0; i < numDays; i++) {
        const dKey = shiftDateKey(startDateKey, i);
        buckets.push({
            key: dKey,
            startDateKey: dKey,
            endDateKey: dKey,
            label: formatDateShort(dKey),
            fullLabel: formatDateFull(dKey)
        });
    }

    return {
        granularity: 'day',
        startDateKey: buckets[0].startDateKey,
        endDateKey: buckets[buckets.length - 1].endDateKey,
        buckets
    };
};

module.exports = {
    getVnDateKey,
    shiftDateKey,
    shiftMonthKey,
    getDaysInMonth,
    getWeekStartKey,
    formatDateShort,
    formatDateFull,
    formatMonthLabel,
    formatMonthFull,
    classifyDevice,
    buildAnalyticsBuckets
};
