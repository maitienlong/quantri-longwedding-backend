const mongoose = require("mongoose");

const luckyDrawResultSchema = new mongoose.Schema({
  khachHangId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "khachhang",
    required: true,
    index: true
  },
  tenKhachHang: {
    type: String,
    default: ""
  },
  soDienThoai: {
    type: String,
    default: ""
  },
  hopDongId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "hopdong",
    default: null
  },
  maHopDong: {
    type: String,
    default: ""
  },
  programId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "LuckyDrawProgram",
    required: true,
    index: true
  },
  programTitle: {
    type: String,
    default: ""
  },
  programCode: {
    type: String,
    default: ""
  },
  prizeId: {
    type: mongoose.Schema.Types.ObjectId,
    required: true
  },
  prizeName: {
    type: String,
    required: true
  },
  prizeType: {
    type: String,
    enum: ["voucher", "gift", "discount_direct", "extra_spin", "no_prize"],
    default: "gift"
  },
  valueText: {
    type: String,
    default: ""
  },
  prizeIcon: {
    type: String,
    default: "🎁"
  },
  prizeColor: {
    type: String,
    default: "#d4af37"
  },
  claimCode: {
    type: String,
    unique: true,
    sparse: true,
    uppercase: true,
    trim: true,
    index: true
  },
  voucherId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Voucher",
    default: null
  },
  voucherCode: {
    type: String,
    default: ""
  },
  redemptionStatus: {
    type: String,
    enum: ["unclaimed", "redeemed", "expired", "no_prize", "auto_applied", "cancelled"],
    default: "unclaimed",
    index: true
  },
  redeemedAt: {
    type: Date,
    default: null
  },
  redeemedBy: {
    type: String,
    default: ""
  },
  redeemedNote: {
    type: String,
    default: ""
  },
  appliedMaHopDong: {
    type: String,
    default: ""
  },
  cancelReason: {
    type: String,
    default: ""
  },
  cancelledAt: {
    type: Date,
    default: null
  },
  cancelledBy: {
    type: String,
    default: ""
  },
  refundedSpin: {
    type: Boolean,
    default: false
  },
  restoredStock: {
    type: Boolean,
    default: false
  },
  drawnAt: {
    type: Date,
    default: Date.now,
    index: true
  }
}, {
  timestamps: true
});

module.exports = mongoose.model("LuckyDrawResult", luckyDrawResultSchema);
