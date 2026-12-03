const mongoose = require("mongoose");

const prizeItemSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, "Tên giải thưởng không được để trống"],
    trim: true
  },
  shortLabel: {
    type: String,
    default: "",
    trim: true
  },
  description: {
    type: String,
    default: "",
    trim: true
  },
  prizeType: {
    type: String,
    enum: ["voucher", "gift", "discount_direct", "extra_spin", "no_prize"],
    default: "gift"
  },
  voucherId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Voucher",
    default: null
  },
  valueText: {
    type: String,
    default: "",
    trim: true
  },
  extraSpinsCount: {
    type: Number,
    default: 1,
    min: 1
  },
  color: {
    type: String,
    default: "#d4af37"
  },
  textColor: {
    type: String,
    default: "#0f172a"
  },
  icon: {
    type: String,
    default: "🎁"
  },
  image: {
    type: String,
    default: ""
  },
  weight: {
    type: Number,
    default: 10,
    min: [0, "Trọng số trúng thưởng không thể âm"]
  },
  totalQuantity: {
    type: Number,
    default: null // null = không giới hạn
  },
  remainingQuantity: {
    type: Number,
    default: null // null = không giới hạn
  },
  order: {
    type: Number,
    default: 0
  },
  isActive: {
    type: Boolean,
    default: true
  }
}, { _id: true });

const luckyDrawProgramSchema = new mongoose.Schema({
  code: {
    type: String,
    required: [true, "Mã chương trình không được để trống"],
    unique: true,
    uppercase: true,
    trim: true,
    index: true
  },
  title: {
    type: String,
    required: [true, "Tên chương trình bốc thăm không được để trống"],
    trim: true
  },
  description: {
    type: String,
    default: "",
    trim: true
  },
  bannerImage: {
    type: String,
    default: ""
  },
  theme: {
    type: String,
    enum: ["luxury-gold", "wedding", "tet", "quoc-khanh", "pastel-rose"],
    default: "luxury-gold"
  },
  gameMode: {
    type: String,
    enum: ["wheel", "mystery_box", "scratch_card"],
    default: "wheel"
  },
  status: {
    type: String,
    enum: ["draft", "active", "paused", "ended"],
    default: "active",
    index: true
  },
  startDate: {
    type: Date,
    default: null
  },
  endDate: {
    type: Date,
    default: null
  },
  requireExplicitGrant: {
    type: Boolean,
    default: true
  },
  scopeType: {
    type: String,
    enum: ["general", "contract_bound"],
    default: "general"
  },
  boundContracts: [
    {
      hopDongId: { type: mongoose.Schema.Types.ObjectId, ref: "hopdong", default: null },
      maHopDong: { type: String, trim: true, default: "" },
      tenKhachHang: { type: String, trim: true, default: "" }
    }
  ],
  showWinnerTicker: {
    type: Boolean,
    default: true
  },
  prizes: {
    type: [prizeItemSchema],
    default: []
  },
  createdBy: {
    type: String,
    default: "Hệ thống"
  }
}, {
  timestamps: true
});

luckyDrawProgramSchema.index({ status: 1, startDate: 1, endDate: 1 });

module.exports = mongoose.model("LuckyDrawProgram", luckyDrawProgramSchema);
