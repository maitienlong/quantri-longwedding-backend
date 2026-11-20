const mongoose = require('mongoose');

/**
 * Lưu phiên truy cập website theo từng ngày (UTC+7) để tổng hợp chính xác
 * số lượt truy cập và số khách duy nhất theo ngày / tuần / tháng.
 */
const visitorSessionSchema = new mongoose.Schema({
    dateKey: { type: String, required: true, index: true }, // YYYY-MM-DD (Asia/Ho_Chi_Minh)
    sessionId: { type: String, required: true },
    visitorKey: { type: String, required: true, index: true }, // visitorId || ip
    ip: { type: String, required: true },
    username: { type: String, default: 'Khách vãng lai' },
    isCustomer: { type: Boolean, default: false },
    device: { type: String, default: 'Unknown Device' },
    city: { type: String, default: 'Hà Nội' },
    country: { type: String, default: 'Việt Nam' },
    lastPage: { type: String, default: '/' },
    pages: { type: [String], default: [] },
    pageViews: { type: Number, default: 1 },
    heartbeatCount: { type: Number, default: 1 },
    firstSeen: { type: Date, default: Date.now },
    lastSeen: { type: Date, default: Date.now }
});

visitorSessionSchema.index({ dateKey: 1, sessionId: 1 }, { unique: true });
visitorSessionSchema.index({ dateKey: 1, visitorKey: 1 });
visitorSessionSchema.index({ lastSeen: -1 });

module.exports = mongoose.model('VisitorSession', visitorSessionSchema);
