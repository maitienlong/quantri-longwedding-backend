const mongoose = require("mongoose");

const luckyDrawPermissionSchema = new mongoose.Schema({
  khachHangId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "khachhang",
    required: true,
    index: true
  },
  programId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "LuckyDrawProgram",
    required: true,
    index: true
  },
  hopDongId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "hopdong",
    default: null
  },
  maHopDong: {
    type: String,
    default: "",
    trim: true
  },
  isEnabled: {
    type: Boolean,
    default: true,
    index: true
  },
  totalSpins: {
    type: Number,
    default: 1,
    min: [0, "Tổng lượt bốc thăm không thể âm"]
  },
  usedSpins: {
    type: Number,
    default: 0,
    min: [0, "Số lượt đã dùng không thể âm"]
  },
  grantReason: {
    type: String,
    default: "",
    trim: true
  },
  grantedBy: {
    type: String,
    default: "Quản trị viên"
  },
  expiresAt: {
    type: Date,
    default: null
  }
}, {
  timestamps: true
});

luckyDrawPermissionSchema.index({ khachHangId: 1, programId: 1, maHopDong: 1 }, { unique: true });

module.exports = mongoose.model("LuckyDrawPermission", luckyDrawPermissionSchema);
