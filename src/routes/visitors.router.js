const express = require('express');
const router = express.Router();
const axios = require('axios');

// In-memory cache for active visitors
const activeVisitors = new Map();

const BlockedIP = require('../models/blockedIp.model');
const VisitorLog = require('../models/visitorLog.model');
const VisitorSession = require('../models/visitorSession.model');
const authMiddleware = require('../middleware/auth.middleware');
const checkRole = require('../middleware/role.middleware');
const {
    getVnDateKey,
    shiftDateKey,
    shiftMonthKey,
    getDaysInMonth,
    getWeekStartKey,
    classifyDevice,
    buildAnalyticsBuckets
} = require('../utils/visitorAnalytics');

// In-memory cache for IP locations & DB write throttling to avoid redundant DB/API calls
const ipGeoCache = new Map();
const lastDbWriteMap = new Map();
const sessionSyncCache = new Map();

const isPrivateIp = (ip) => {
    if (!ip) return true;
    return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost' ||
           ip.startsWith('192.168.') || ip.startsWith('10.') ||
           ip.startsWith('172.16.') || ip.startsWith('172.31.');
};

const localFallbacks = [
    { city: 'Hà Nội', country: 'Việt Nam', countryCode: 'VN', lat: 21.0285, lng: 105.8542 },
    { city: 'TP. Hồ Chí Minh', country: 'Việt Nam', countryCode: 'VN', lat: 10.8231, lng: 106.6297 },
    { city: 'Đà Nẵng', country: 'Việt Nam', countryCode: 'VN', lat: 16.0544, lng: 108.2022 },
    { city: 'Hải Phòng', country: 'Việt Nam', countryCode: 'VN', lat: 20.8449, lng: 106.6881 }
];

async function getIpLocation(ip) {
    if (isPrivateIp(ip)) {
        const index = Math.abs(ip.split('.').reduce((acc, part) => acc + parseInt(part || 0, 10), 0)) % localFallbacks.length;
        return localFallbacks[index];
    }

    if (ipGeoCache.has(ip)) {
        return ipGeoCache.get(ip);
    }

    try {
        const res = await axios.get(`http://ip-api.com/json/${ip}?fields=status,message,country,countryCode,city,lat,lon`, { timeout: 3000 });
        if (res.data && res.data.status === 'success') {
            const geo = {
                city: res.data.city || 'Unknown City',
                country: res.data.country || 'Unknown Country',
                countryCode: res.data.countryCode || 'VN',
                lat: res.data.lat || 21.0285,
                lng: res.data.lon || 105.8542
            };
            ipGeoCache.set(ip, geo);
            return geo;
        }
    } catch (e) {
        console.error(`Geolocation lookup failed for ${ip}:`, e.message);
    }

    const fallback = { city: 'Hà Nội', country: 'Việt Nam', countryCode: 'VN', lat: 21.0285, lng: 105.8542 };
    ipGeoCache.set(ip, fallback);
    return fallback;
}

const aggregatePeriodSummary = async (startDateKey, endDateKey) => {
    const [res] = await VisitorSession.aggregate([
        { $match: { dateKey: { $gte: startDateKey, $lte: endDateKey } } },
        {
            $group: {
                _id: null,
                sessions: { $sum: 1 },
                pageViews: { $sum: { $ifNull: ['$pageViews', 1] } },
                visitorSet: { $addToSet: '$visitorKey' },
                customerSet: {
                    $addToSet: {
                        $cond: [{ $eq: ['$isCustomer', true] }, '$visitorKey', '$$REMOVE']
                    }
                }
            }
        }
    ]);

    if (!res) {
        return { sessions: 0, uniqueVisitors: 0, customers: 0, guests: 0, pageViews: 0 };
    }

    const uniqueVisitors = Array.isArray(res.visitorSet) ? res.visitorSet.length : 0;
    const customers = Array.isArray(res.customerSet) ? res.customerSet.length : 0;
    return {
        sessions: res.sessions || 0,
        uniqueVisitors,
        customers,
        guests: Math.max(0, uniqueVisitors - customers),
        pageViews: res.pageViews || 0
    };
};

// Endpoint for frontend website to send heartbeats
router.post('/heartbeat', async (req, res) => {
    try {
        const { sessionId, visitorId, device, page, username } = req.body;
        if (!sessionId) {
            return res.status(400).json({ status: 'error', message: 'Missing sessionId' });
        }
        const now = Date.now();
        const nowDate = new Date(now);
        const dateKey = getVnDateKey(nowDate);
        
        let ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || req.ip;
        if (ip && ip.includes(',')) ip = ip.split(',')[0].trim();
        if (ip === '::1') ip = '127.0.0.1';
        if (ip && ip.startsWith('::ffff:')) ip = ip.replace('::ffff:', '');

        const geo = await getIpLocation(ip);
        const userDisplayName = username || 'Khách vãng lai';
        const resolvedDevice = device || req.headers['user-agent'] || 'Unknown Device';
        const cleanPage = (typeof page === 'string' && page.trim()) ? page.trim().slice(0, 200) : '/';
        const isCustomer = Boolean(userDisplayName && userDisplayName !== 'Khách vãng lai');
        const visitorKey = (typeof visitorId === 'string' && visitorId.trim()) ? visitorId.trim() : ip;

        if (activeVisitors.has(sessionId)) {
            const visitor = activeVisitors.get(sessionId);
            visitor.lastHeartbeat = now;
            visitor.page = cleanPage || visitor.page;
            if (device) visitor.device = device;
            if (isCustomer) visitor.username = userDisplayName;
            visitor.city = geo.city;
            visitor.country = geo.country;
            visitor.countryCode = geo.countryCode;
            visitor.lat = geo.lat;
            visitor.lng = geo.lng;
            activeVisitors.set(sessionId, visitor);
        } else {
            activeVisitors.set(sessionId, {
                id: sessionId,
                ip,
                device: resolvedDevice,
                page: cleanPage,
                username: userDisplayName,
                city: geo.city,
                country: geo.country,
                countryCode: geo.countryCode,
                lat: geo.lat,
                lng: geo.lng,
                startTime: now,
                lastHeartbeat: now
            });
        }
        
        // Clean up inactive visitors (>15s)
        activeVisitors.forEach((value, key) => {
            if (now - value.lastHeartbeat > 15000) {
                activeVisitors.delete(key);
            }
        });

        // Track daily session & unique visitor for day/week/month aggregation
        const sessionCacheKey = `${dateKey}:${sessionId}`;
        const cachedSession = sessionSyncCache.get(sessionCacheKey);
        const pageChanged = !cachedSession || cachedSession.lastPage !== cleanPage;
        const upgradedToCustomer = Boolean(isCustomer && (!cachedSession || !cachedSession.isCustomer));
        const shouldSyncSession = !cachedSession || pageChanged || upgradedToCustomer || (now - cachedSession.lastSync > 60000);

        if (shouldSyncSession) {
            sessionSyncCache.set(sessionCacheKey, {
                lastPage: cleanPage,
                isCustomer: Boolean(isCustomer || cachedSession?.isCustomer),
                lastSync: now
            });
            if (sessionSyncCache.size > 5000) {
                sessionSyncCache.forEach((_, k) => {
                    if (!k.startsWith(dateKey)) sessionSyncCache.delete(k);
                });
            }

            try {
                const updateDoc = {
                    $set: {
                        visitorKey,
                        ip,
                        device: resolvedDevice,
                        city: geo.city,
                        country: geo.country,
                        lastPage: cleanPage,
                        lastSeen: nowDate
                    },
                    $inc: {
                        heartbeatCount: 1,
                        ...(cachedSession && pageChanged ? { pageViews: 1 } : {})
                    },
                    $addToSet: { pages: cleanPage },
                    $setOnInsert: {
                        dateKey,
                        sessionId,
                        firstSeen: nowDate,
                        ...(cachedSession ? {} : { pageViews: 1 })
                    }
                };
                if (isCustomer) {
                    updateDoc.$set.username = userDisplayName;
                    updateDoc.$set.isCustomer = true;
                } else {
                    updateDoc.$setOnInsert.username = userDisplayName;
                    updateDoc.$setOnInsert.isCustomer = false;
                }

                await VisitorSession.findOneAndUpdate(
                    { dateKey, sessionId },
                    updateDoc,
                    { upsert: true, new: true }
                );
            } catch (sessErr) {
                if (sessErr.code !== 11000) {
                    console.error("Error saving VisitorSession:", sessErr.message);
                }
            }
        }

        // Database log (throttled: only write to MongoDB once every 60s per IP to reduce I/O load)
        const lastDbWrite = lastDbWriteMap.get(ip) || 0;
        if (now - lastDbWrite > 60000) {
            lastDbWriteMap.set(ip, now);
            try {
                let log = await VisitorLog.findOne({ ip });
                if (log) {
                    log.visitCount = (log.visitCount || 0) + 1;
                    log.lastSeen = new Date();
                    log.device = device || log.device;
                    log.page = cleanPage || log.page;
                    if (isCustomer) {
                        log.username = userDisplayName;
                    }
                    log.city = geo.city;
                    log.country = geo.country;
                    log.countryCode = geo.countryCode;
                    log.lat = geo.lat;
                    log.lng = geo.lng;
                    await log.save();
                } else {
                    await VisitorLog.create({
                        ip,
                        sessionId,
                        device: resolvedDevice,
                        page: cleanPage,
                        username: userDisplayName,
                        city: geo.city,
                        country: geo.country,
                        countryCode: geo.countryCode,
                        lat: geo.lat,
                        lng: geo.lng,
                        visitCount: 1,
                        lastSeen: new Date()
                    });
                }
            } catch (dbErr) {
                console.error("Error saving VisitorLog:", dbErr.message);
            }
        }
        
        res.json({ status: 'success' });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Endpoint for stats summary (Optimized with MongoDB Aggregation)
router.get('/stats', async (req, res) => {
    try {
        const now = new Date();
        const startOfToday = new Date();
        startOfToday.setHours(0, 0, 0, 0);

        const todayKey = getVnDateKey(now);
        const weekStartKey = getWeekStartKey(todayKey);
        const monthStartKey = `${todayKey.slice(0, 7)}-01`;

        const [summaryAgg, todayIpVisits, countryAgg, todaySessSummary, weekSessSummary, monthSessSummary] = await Promise.all([
            VisitorLog.aggregate([
                {
                    $group: {
                        _id: null,
                        totalVisits: { $sum: { $ifNull: ['$visitCount', 1] } },
                        uniqueIpsCount: { $sum: 1 }
                    }
                }
            ]),
            VisitorLog.countDocuments({ lastSeen: { $gte: startOfToday } }),
            VisitorLog.aggregate([
                {
                    $group: {
                        _id: { $ifNull: ['$country', 'Việt Nam'] },
                        count: { $sum: { $ifNull: ['$visitCount', 1] } }
                    }
                },
                { $sort: { count: -1 } },
                { $limit: 5 }
            ]),
            aggregatePeriodSummary(todayKey, todayKey),
            aggregatePeriodSummary(weekStartKey, todayKey),
            aggregatePeriodSummary(monthStartKey, todayKey)
        ]);

        const totalVisits = summaryAgg[0]?.totalVisits || 0;
        const uniqueIpsCount = summaryAgg[0]?.uniqueIpsCount || 0;
        const topCountries = countryAgg.map(item => ({
            country: item._id || 'Việt Nam',
            count: item.count
        }));

        res.json({
            status: 'success',
            data: {
                totalVisits,
                uniqueIpsCount,
                todayVisits: Math.max(todaySessSummary.sessions, todayIpVisits),
                todaySessions: todaySessSummary.sessions,
                todayUniqueVisitors: todaySessSummary.uniqueVisitors,
                todayCustomers: todaySessSummary.customers,
                todayPageViews: todaySessSummary.pageViews,
                weekSessions: weekSessSummary.sessions,
                weekUniqueVisitors: weekSessSummary.uniqueVisitors,
                monthSessions: monthSessSummary.sessions,
                monthUniqueVisitors: monthSessSummary.uniqueVisitors,
                activeOnline: activeVisitors.size,
                topCountries
            }
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Endpoint tổng hợp lượt truy cập theo ngày / tuần / tháng
router.get('/analytics', authMiddleware, async (req, res) => {
    try {
        const granularity = ['day', 'week', 'month'].includes(req.query.granularity)
            ? req.query.granularity
            : 'day';
        const now = new Date();
        const todayKey = getVnDateKey(now);
        const yesterdayKey = shiftDateKey(todayKey, -1);

        const thisWeekStart = getWeekStartKey(todayKey);
        const lastWeekStart = shiftDateKey(thisWeekStart, -7);
        const lastWeekEnd = shiftDateKey(thisWeekStart, -1);

        const thisMonthKey = todayKey.slice(0, 7);
        const lastMonthKey = shiftMonthKey(thisMonthKey, -1);
        const thisMonthStart = `${thisMonthKey}-01`;
        const thisMonthEnd = `${thisMonthKey}-${String(getDaysInMonth(thisMonthKey)).padStart(2, '0')}`;
        const lastMonthStart = `${lastMonthKey}-01`;
        const lastMonthEnd = `${lastMonthKey}-${String(getDaysInMonth(lastMonthKey)).padStart(2, '0')}`;

        const { startDateKey, endDateKey, buckets } = buildAnalyticsBuckets(
            granularity,
            { range: req.query.range, month: req.query.month },
            now
        );

        const rangeMatch = { dateKey: { $gte: startDateKey, $lte: endDateKey } };

        const timelinePipeline = granularity === 'week'
            ? VisitorSession.aggregate([
                { $match: rangeMatch },
                {
                    $group: {
                        _id: { dateKey: '$dateKey', visitorKey: '$visitorKey' },
                        sessions: { $sum: 1 },
                        pageViews: { $sum: { $ifNull: ['$pageViews', 1] } },
                        isCustomer: { $max: { $cond: [{ $eq: ['$isCustomer', true] }, 1, 0] } }
                    }
                }
            ])
            : VisitorSession.aggregate([
                { $match: rangeMatch },
                {
                    $group: {
                        _id: granularity === 'month' ? { $substrBytes: ['$dateKey', 0, 7] } : '$dateKey',
                        sessions: { $sum: 1 },
                        pageViews: { $sum: { $ifNull: ['$pageViews', 1] } },
                        visitorSet: { $addToSet: '$visitorKey' },
                        customerSet: {
                            $addToSet: {
                                $cond: [{ $eq: ['$isCustomer', true] }, '$visitorKey', '$$REMOVE']
                            }
                        }
                    }
                }
            ]);

        const [
            todaySummary,
            yesterdaySummary,
            thisWeekSummary,
            lastWeekSummary,
            thisMonthSummary,
            lastMonthSummary,
            rangeTotalSummary,
            timelineAgg,
            topPagesAgg,
            devicesAgg
        ] = await Promise.all([
            aggregatePeriodSummary(todayKey, todayKey),
            aggregatePeriodSummary(yesterdayKey, yesterdayKey),
            aggregatePeriodSummary(thisWeekStart, todayKey),
            aggregatePeriodSummary(lastWeekStart, lastWeekEnd),
            aggregatePeriodSummary(thisMonthStart, thisMonthEnd),
            aggregatePeriodSummary(lastMonthStart, lastMonthEnd),
            aggregatePeriodSummary(startDateKey, endDateKey),
            timelinePipeline,
            VisitorSession.aggregate([
                { $match: rangeMatch },
                { $unwind: '$pages' },
                { $group: { _id: '$pages', sessions: { $sum: 1 } } },
                { $sort: { sessions: -1 } },
                { $limit: 8 }
            ]),
            VisitorSession.aggregate([
                { $match: rangeMatch },
                { $group: { _id: { $ifNull: ['$device', 'Unknown'] }, count: { $sum: 1 } } }
            ])
        ]);

        const bucketStatsMap = new Map();

        if (granularity === 'week') {
            const weekCollectors = new Map();
            buckets.forEach((b) => {
                weekCollectors.set(b.key, {
                    sessions: 0,
                    pageViews: 0,
                    visitors: new Set(),
                    customers: new Set()
                });
            });

            timelineAgg.forEach((row) => {
                const wKey = getWeekStartKey(row._id.dateKey);
                const col = weekCollectors.get(wKey);
                if (!col) return;
                col.sessions += row.sessions || 0;
                col.pageViews += row.pageViews || 0;
                col.visitors.add(row._id.visitorKey);
                if (row.isCustomer === 1) {
                    col.customers.add(row._id.visitorKey);
                }
            });

            weekCollectors.forEach((col, wKey) => {
                const uniqueVisitors = col.visitors.size;
                const customers = col.customers.size;
                bucketStatsMap.set(wKey, {
                    sessions: col.sessions,
                    uniqueVisitors,
                    customers,
                    guests: Math.max(0, uniqueVisitors - customers),
                    pageViews: col.pageViews
                });
            });
        } else {
            timelineAgg.forEach((row) => {
                const uniqueVisitors = Array.isArray(row.visitorSet) ? row.visitorSet.length : 0;
                const customers = Array.isArray(row.customerSet) ? row.customerSet.length : 0;
                bucketStatsMap.set(row._id, {
                    sessions: row.sessions || 0,
                    uniqueVisitors,
                    customers,
                    guests: Math.max(0, uniqueVisitors - customers),
                    pageViews: row.pageViews || 0
                });
            });
        }

        const timeline = buckets.map((b) => {
            const stat = bucketStatsMap.get(b.key) || {
                sessions: 0,
                uniqueVisitors: 0,
                customers: 0,
                guests: 0,
                pageViews: 0
            };
            return {
                key: b.key,
                label: b.label,
                fullLabel: b.fullLabel,
                startDateKey: b.startDateKey,
                endDateKey: b.endDateKey,
                ...stat
            };
        });

        const deviceTotals = { Mobile: 0, Desktop: 0, Tablet: 0 };
        devicesAgg.forEach((item) => {
            const cat = classifyDevice(item._id);
            deviceTotals[cat] = (deviceTotals[cat] || 0) + (item.count || 0);
        });

        const topPages = topPagesAgg.map((item) => ({
            page: item._id || '/',
            sessions: item.sessions || 0
        }));

        res.json({
            status: 'success',
            data: {
                granularity,
                startDateKey,
                endDateKey,
                overview: {
                    today: todaySummary,
                    yesterday: yesterdaySummary,
                    thisWeek: thisWeekSummary,
                    lastWeek: lastWeekSummary,
                    thisMonth: thisMonthSummary,
                    lastMonth: lastMonthSummary,
                    selectedRangeTotal: {
                        ...rangeTotalSummary,
                        avgSessionsPerBucket: buckets.length > 0
                            ? Math.round((rangeTotalSummary.sessions / buckets.length) * 10) / 10
                            : 0
                    }
                },
                timeline,
                topPages,
                topDevices: Object.entries(deviceTotals).map(([device, count]) => ({ device, count }))
            }
        });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Endpoint for map markers
router.get('/map-locations', async (req, res) => {
    try {
        const logs = await VisitorLog.find().sort({ lastSeen: -1 }).limit(500);
        const locations = logs.map(log => ({
            id: log._id,
            ip: log.ip,
            username: log.username,
            city: log.city,
            country: log.country,
            countryCode: log.countryCode,
            lat: log.lat,
            lng: log.lng,
            visitCount: log.visitCount,
            device: log.device,
            page: log.page,
            lastSeen: log.lastSeen,
            isBlocked: global.blockedIPs ? global.blockedIPs.has(log.ip) : false
        }));

        res.json({ status: 'success', data: locations });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Endpoint for visitor IP access logs
router.get('/logs', authMiddleware, checkRole(["Quản lý"]), async (req, res) => {
    try {
        const logs = await VisitorLog.find().sort({ lastSeen: -1 }).limit(1000);
        const data = logs.map(log => ({
            ...log.toObject(),
            isBlocked: global.blockedIPs ? global.blockedIPs.has(log.ip) : false
        }));

        res.json({ status: 'success', data });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Endpoint for active visitors
router.get('/active', (req, res) => {
    try {
        const now = Date.now();
        activeVisitors.forEach((value, key) => {
            if (now - value.lastHeartbeat > 15000) {
                activeVisitors.delete(key);
            }
        });
        
        const visitorsList = Array.from(activeVisitors.values()).map(v => ({
            id: v.id,
            ip: v.ip,
            username: v.username || 'Khách vãng lai',
            city: v.city || 'Hà Nội',
            country: v.country || 'Việt Nam',
            device: v.device,
            page: v.page,
            startTime: v.startTime,
            isBlocked: global.blockedIPs ? global.blockedIPs.has(v.ip) : false
        }));
        
        visitorsList.sort((a, b) => b.startTime - a.startTime);
        
        res.json({ status: 'success', data: visitorsList });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Get blocked IPs
router.get('/blocked', authMiddleware, checkRole(["Quản lý"]), async (req, res) => {
    try {
        const blockedList = await BlockedIP.find().sort({ blockedAt: -1 });
        res.json({ status: 'success', data: blockedList });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Block an IP (Chỉ Quản lý được phép chặn IP)
router.post('/block', authMiddleware, checkRole(["Quản lý"]), async (req, res) => {
    try {
        const { ip } = req.body;
        if (!ip) return res.status(400).json({ status: 'error', message: 'Missing IP address' });
        if (ip === '127.0.0.1' || ip === 'localhost') {
            return res.status(400).json({ status: 'error', message: 'Cannot block localhost' });
        }
        
        const existing = await BlockedIP.findOne({ ip });
        if (!existing) {
            await BlockedIP.create({ ip });
        }
        
        if (global.blockedIPs) {
            global.blockedIPs.add(ip);
        }
        
        res.json({ status: 'success', message: `Blocked IP ${ip}` });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

// Unblock an IP (Chỉ Quản lý được phép gỡ chặn IP)
router.post('/unblock', authMiddleware, checkRole(["Quản lý"]), async (req, res) => {
    try {
        const { ip } = req.body;
        if (!ip) return res.status(400).json({ status: 'error', message: 'Missing IP address' });
        
        await BlockedIP.deleteOne({ ip });
        
        if (global.blockedIPs) {
            global.blockedIPs.delete(ip);
        }
        
        res.json({ status: 'success', message: `Unblocked IP ${ip}` });
    } catch (err) {
        res.status(500).json({ status: 'error', message: err.message });
    }
});

module.exports = router;
