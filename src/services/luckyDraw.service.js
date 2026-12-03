const mongoose = require("mongoose");
const LuckyDrawProgram = require("../models/luckyDrawProgram.model");
const LuckyDrawPermission = require("../models/luckyDrawPermission.model");
const LuckyDrawResult = require("../models/luckyDrawResult.model");
const KhachHang = require("../models/khachHang.model");
const Voucher = require("../models/voucher.model");
const { success, error } = require("../utils/response");
const { createLog } = require("../utils/logger");

let permissionIndexMigrated = false;
async function ensurePermissionIndexes() {
  if (permissionIndexMigrated) return;
  try {
    const indexes = await LuckyDrawPermission.collection.indexes();
    const legacyIdx = indexes.find((idx) => idx.name === "khachHangId_1_programId_1");
    if (legacyIdx) {
      await LuckyDrawPermission.collection.dropIndex("khachHangId_1_programId_1");
    }
    await LuckyDrawPermission.syncIndexes();
    permissionIndexMigrated = true;
  } catch (e) {
    permissionIndexMigrated = true;
  }
}

function generateRandomCode(len = 6) {
  const chars = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let result = "";
  for (let i = 0; i < len; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

function maskPhone(phone) {
  if (!phone) return "***";
  const clean = String(phone).trim();
  if (clean.length <= 6) return clean.slice(0, 2) + "***";
  return clean.slice(0, 3) + "***" + clean.slice(-3);
}

function resolveCustomerIdFromRequest(req) {
  const isStaff = Boolean(req.user?.username);
  if (isStaff) {
    return req.query.customerId || req.body?.customerId || req.params.customerId || req.user?.id;
  }
  return req.user?.id;
}

function isProgramCurrentlyValid(program, now = new Date()) {
  if (!program || program.status !== "active") return false;
  if (program.startDate && new Date(program.startDate) > now) return false;
  if (program.endDate && new Date(program.endDate) < now) return false;
  return true;
}

function formatPrizeForCustomer(prize) {
  const isLimited = prize.totalQuantity !== null && prize.totalQuantity !== undefined;
  const remaining = isLimited ? Math.max(0, Number(prize.remainingQuantity || 0)) : null;
  return {
    _id: prize._id,
    name: prize.name,
    shortLabel: prize.shortLabel || prize.name,
    description: prize.description || "",
    prizeType: prize.prizeType,
    valueText: prize.valueText || "",
    extraSpinsCount: prize.extraSpinsCount || 1,
    color: prize.color || "#d4af37",
    textColor: prize.textColor || "#0f172a",
    icon: prize.icon || "🎁",
    image: prize.image || "",
    order: prize.order || 0,
    isLimited,
    isOutOfStock: isLimited ? remaining <= 0 : false
  };
}

function normalizePrizesPayload(rawPrizes = [], existingPrizes = []) {
  if (!Array.isArray(rawPrizes)) return [];
  const existingMap = new Map(
    (existingPrizes || []).map((p) => [String(p._id), p])
  );

  return rawPrizes
    .filter((p) => p && String(p.name || "").trim() !== "")
    .map((p, idx) => {
      const hasTotal =
        p.totalQuantity !== null &&
        p.totalQuantity !== undefined &&
        p.totalQuantity !== "" &&
        Number(p.totalQuantity) > 0;
      const totalQty = hasTotal ? Math.max(1, Math.floor(Number(p.totalQuantity))) : null;

      let remainingQty = null;
      if (totalQty !== null) {
        const oldPrize = p._id ? existingMap.get(String(p._id)) : null;
        if (
          p.remainingQuantity !== null &&
          p.remainingQuantity !== undefined &&
          p.remainingQuantity !== ""
        ) {
          remainingQty = Math.max(0, Math.min(totalQty, Math.floor(Number(p.remainingQuantity))));
        } else if (oldPrize && oldPrize.totalQuantity !== null && oldPrize.totalQuantity !== undefined) {
          const delta = totalQty - Number(oldPrize.totalQuantity);
          remainingQty = Math.max(0, Math.min(totalQty, Number(oldPrize.remainingQuantity || 0) + delta));
        } else {
          remainingQty = totalQty;
        }
      }

      const prizeObj = {
        name: String(p.name).trim(),
        shortLabel: String(p.shortLabel || "").trim(),
        description: String(p.description || "").trim(),
        prizeType: ["voucher", "gift", "discount_direct", "extra_spin", "no_prize"].includes(p.prizeType)
          ? p.prizeType
          : "gift",
        voucherId: p.voucherId && mongoose.Types.ObjectId.isValid(p.voucherId) ? p.voucherId : null,
        valueText: String(p.valueText || "").trim(),
        extraSpinsCount: Math.max(1, Number(p.extraSpinsCount) || 1),
        color: p.color || "#d4af37",
        textColor: p.textColor || "#0f172a",
        icon: p.icon || "🎁",
        image: p.image || "",
        weight: Math.max(0, Number(p.weight !== undefined ? p.weight : 10)),
        totalQuantity: totalQty,
        remainingQuantity: remainingQty,
        order: p.order !== undefined ? Number(p.order) : idx,
        isActive: p.isActive !== false
      };

      if (p._id && mongoose.Types.ObjectId.isValid(p._id)) {
        prizeObj._id = p._id;
      }
      return prizeObj;
    });
}

function pickWeightedPrize(prizesPool) {
  if (!Array.isArray(prizesPool) || prizesPool.length === 0) return null;
  let totalWeight = 0;
  const weighted = prizesPool.map((p) => {
    const w = Math.max(0, Number(p.weight || 0));
    totalWeight += w;
    return { prize: p, weight: w };
  });

  if (totalWeight <= 0) {
    return prizesPool[Math.floor(Math.random() * prizesPool.length)];
  }

  let r = Math.random() * totalWeight;
  for (const item of weighted) {
    if (item.weight <= 0) continue;
    if (r <= item.weight) return item.prize;
    r -= item.weight;
  }
  return weighted.find((item) => item.weight > 0)?.prize || prizesPool[0];
}

// =======================================================
// CUSTOMER PORTAL ENDPOINTS (JWT KhachHang hoặc Staff test)
// =======================================================

exports.getCustomerPrograms = async (req, res) => {
  try {
    const customerId = resolveCustomerIdFromRequest(req);
    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return error(res, "Không xác định được tài khoản khách hàng", 401);
    }

    const now = new Date();
    const permissions = await LuckyDrawPermission.find({
      khachHangId: customerId,
      isEnabled: true,
      $or: [{ expiresAt: null }, { expiresAt: { $gte: now } }]
    }).populate("programId");

    const programs = [];
    let totalRemainingSpins = 0;

    for (const perm of permissions) {
      const prog = perm.programId;
      if (!isProgramCurrentlyValid(prog, now)) continue;

      const activePrizes = (prog.prizes || [])
        .filter((p) => p.isActive !== false)
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .map(formatPrizeForCustomer);

      if (activePrizes.length === 0) continue;

      const remainingSpins = Math.max(0, Number(perm.totalSpins || 0) - Number(perm.usedSpins || 0));
      totalRemainingSpins += remainingSpins;

      programs.push({
        permissionId: perm._id,
        programId: prog._id,
        code: prog.code,
        title: prog.title,
        description: prog.description,
        bannerImage: prog.bannerImage,
        theme: prog.theme,
        gameMode: prog.gameMode,
        scopeType: prog.scopeType || "general",
        startDate: prog.startDate,
        endDate: prog.endDate,
        showWinnerTicker: prog.showWinnerTicker !== false,
        totalSpins: perm.totalSpins,
        usedSpins: perm.usedSpins,
        remainingSpins,
        hopDongId: perm.hopDongId || null,
        maHopDong: perm.maHopDong || "",
        grantReason: perm.grantReason || "",
        expiresAt: perm.expiresAt,
        prizes: activePrizes
      });
    }

    const cancelledNotifications = await LuckyDrawResult.find({
      khachHangId: customerId,
      redemptionStatus: "cancelled"
    })
      .sort({ cancelledAt: -1 })
      .limit(5)
      .select("programTitle prizeName cancelReason cancelledAt refundedSpin maHopDong");

    return success(res, "Kiểm tra quyền bốc thăm thành công", {
      hasAccess: programs.length > 0,
      totalRemainingSpins,
      programs,
      cancelledNotifications
    });
  } catch (err) {
    console.error("Lỗi getCustomerPrograms:", err);
    return error(res, err.message, 500);
  }
};

exports.getCustomerProgramDetail = async (req, res) => {
  try {
    const customerId = resolveCustomerIdFromRequest(req);
    const { programId } = req.params;
    if (!customerId || !mongoose.Types.ObjectId.isValid(programId)) {
      return error(res, "Thông tin chương trình không hợp lệ", 400);
    }

    const now = new Date();
    const perm = await LuckyDrawPermission.findOne({
      khachHangId: customerId,
      programId,
      isEnabled: true,
      $or: [{ expiresAt: null }, { expiresAt: { $gte: now } }]
    }).populate("programId");

    if (!perm || !isProgramCurrentlyValid(perm.programId, now)) {
      return error(res, "Bạn chưa được cấp phép tham gia chương trình này hoặc chương trình đã kết thúc", 403);
    }

    const prog = perm.programId;
    const activePrizes = (prog.prizes || [])
      .filter((p) => p.isActive !== false)
      .sort((a, b) => (a.order || 0) - (b.order || 0))
      .map(formatPrizeForCustomer);

    const remainingSpins = Math.max(0, Number(perm.totalSpins || 0) - Number(perm.usedSpins || 0));

    return success(res, "Lấy chi tiết chương trình thành công", {
      program: {
        permissionId: perm._id,
        programId: prog._id,
        code: prog.code,
        title: prog.title,
        description: prog.description,
        bannerImage: prog.bannerImage,
        theme: prog.theme,
        gameMode: prog.gameMode,
        startDate: prog.startDate,
        endDate: prog.endDate,
        showWinnerTicker: prog.showWinnerTicker !== false,
        totalSpins: perm.totalSpins,
        usedSpins: perm.usedSpins,
        remainingSpins,
        maHopDong: perm.maHopDong || "",
        grantReason: perm.grantReason || "",
        prizes: activePrizes
      }
    });
  } catch (err) {
    console.error("Lỗi getCustomerProgramDetail:", err);
    return error(res, err.message, 500);
  }
};

exports.spinCustomerProgram = async (req, res) => {
  let reservedPerm = null;
  try {
    const customerId = resolveCustomerIdFromRequest(req);
    const { programId, permissionId } = req.body || {};

    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return error(res, "Yêu cầu đăng nhập tài khoản khách hàng", 401);
    }
    if (!programId || !mongoose.Types.ObjectId.isValid(programId)) {
      return error(res, "Chương trình bốc thăm không hợp lệ", 400);
    }

    const now = new Date();
    const program = await LuckyDrawProgram.findById(programId);
    if (!isProgramCurrentlyValid(program, now)) {
      return error(res, "Chương trình bốc thăm hiện không khả dụng hoặc đã hết hạn", 400);
    }

    // Atomic reservation of 1 spin on permission (hỗ trợ permissionId cụ thể theo hợp đồng)
    const permFilter = {
      khachHangId: customerId,
      programId,
      isEnabled: true,
      $or: [{ expiresAt: null }, { expiresAt: { $gte: now } }],
      $expr: { $lt: ["$usedSpins", "$totalSpins"] }
    };
    if (permissionId && mongoose.Types.ObjectId.isValid(permissionId)) {
      permFilter._id = permissionId;
    }

    reservedPerm = await LuckyDrawPermission.findOneAndUpdate(
      permFilter,
      { $inc: { usedSpins: 1 } },
      { new: true }
    );

    if (!reservedPerm) {
      return error(res, "Bạn đã hết lượt bốc thăm hoặc chưa được cấp quyền cho chương trình này", 403);
    }

    const activePrizesOrdered = (program.prizes || [])
      .filter((p) => p.isActive !== false)
      .sort((a, b) => (a.order || 0) - (b.order || 0));

    if (activePrizesOrdered.length === 0) {
      await LuckyDrawPermission.updateOne({ _id: reservedPerm._id }, { $inc: { usedSpins: -1 } });
      return error(res, "Chương trình chưa cấu hình phần thưởng", 400);
    }

    let chosenPrize = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const freshProgram = attempt === 0 ? program : await LuckyDrawProgram.findById(programId);
      const eligiblePool = (freshProgram.prizes || []).filter((p) => {
        if (p.isActive === false) return false;
        if (p.totalQuantity === null || p.totalQuantity === undefined) return true;
        return Number(p.remainingQuantity || 0) > 0;
      });

      if (eligiblePool.length === 0) {
        chosenPrize = null;
        break;
      }

      const candidate = pickWeightedPrize(eligiblePool);
      if (!candidate) break;

      if (candidate.totalQuantity === null || candidate.totalQuantity === undefined) {
        chosenPrize = candidate;
        break;
      }

      // Atomic stock decrement
      const decremented = await LuckyDrawProgram.findOneAndUpdate(
        {
          _id: programId,
          prizes: {
            $elemMatch: {
              _id: candidate._id,
              remainingQuantity: { $gt: 0 }
            }
          }
        },
        { $inc: { "prizes.$.remainingQuantity": -1 } },
        { new: true }
      );

      if (decremented) {
        chosenPrize = candidate;
        break;
      }
    }

    if (!chosenPrize) {
      await LuckyDrawPermission.updateOne({ _id: reservedPerm._id }, { $inc: { usedSpins: -1 } });
      return error(res, "Rất tiếc, tất cả giải thưởng trong phiên này đã được phát hết!", 400);
    }

    const customer = await KhachHang.findById(customerId).select("tenKhachHang soDienThoai");

    // Extra spin handling
    let updatedPermission = reservedPerm;
    if (chosenPrize.prizeType === "extra_spin") {
      const bonusSpins = Math.max(1, Number(chosenPrize.extraSpinsCount) || 1);
      updatedPermission = await LuckyDrawPermission.findByIdAndUpdate(
        reservedPerm._id,
        { $inc: { totalSpins: bonusSpins } },
        { new: true }
      );
    }

    // Voucher subcode issuance if linked (mọi giải có liên kết Voucher đều sinh mã hợp lệ)
    let issuedVoucherCode = "";
    let issuedVoucherId = null;
    if (chosenPrize.voucherId && chosenPrize.prizeType !== "no_prize" && chosenPrize.prizeType !== "extra_spin") {
      try {
        const voucherDoc = await Voucher.findById(chosenPrize.voucherId);
        if (voucherDoc && voucherDoc.isActive) {
          issuedVoucherId = voucherDoc._id;
          if (!Array.isArray(voucherDoc.generatedCodes)) {
            voucherDoc.generatedCodes = [];
          }
          const availableSub = voucherDoc.generatedCodes.find((c) => !c.isClaimed && !c.isUsed && !c.isCancelled);
          if (availableSub) {
            availableSub.isClaimed = true;
            availableSub.claimedName = customer?.tenKhachHang || "Khách hàng";
            availableSub.claimedPhone = customer?.soDienThoai || "";
            availableSub.claimedAt = new Date();
            availableSub.source = "lucky_draw";
            availableSub.luckyDrawProgramId = program._id;
            availableSub.boundKhachHangId = customerId;
            availableSub.boundMaHopDong = reservedPerm.maHopDong || "";
            issuedVoucherCode = availableSub.code;
          } else {
            const existingSet = new Set(voucherDoc.generatedCodes.map((c) => c.code.toUpperCase()));
            let newCodeStr = "";
            for (let i = 0; i < 15; i++) {
              newCodeStr = `${voucherDoc.code}-${generateRandomCode(4)}`;
              if (!existingSet.has(newCodeStr)) break;
            }
            if (!newCodeStr) {
              newCodeStr = `${voucherDoc.code}-${Date.now().toString().slice(-4)}`;
            }
            voucherDoc.generatedCodes.push({
              code: newCodeStr,
              isClaimed: true,
              claimedName: customer?.tenKhachHang || "Khách hàng",
              claimedPhone: customer?.soDienThoai || "",
              claimedAt: new Date(),
              isUsed: false,
              source: "lucky_draw",
              luckyDrawProgramId: program._id,
              boundKhachHangId: customerId,
              boundMaHopDong: reservedPerm.maHopDong || "",
              createdAt: new Date()
            });
            issuedVoucherCode = newCodeStr;
          }
          voucherDoc.markModified("generatedCodes");
          await voucherDoc.save();
        }
      } catch (vErr) {
        console.warn("Cảnh báo sinh mã voucher cho giải thưởng bốc thăm:", vErr.message);
      }
    }

    let claimCode;
    let redemptionStatus = "unclaimed";
    if (chosenPrize.prizeType === "no_prize") {
      redemptionStatus = "no_prize";
    } else if (chosenPrize.prizeType === "extra_spin") {
      redemptionStatus = "auto_applied";
    } else {
      claimCode = issuedVoucherCode || `LW-${generateRandomCode(6)}`;
    }

    const resultDoc = new LuckyDrawResult({
      khachHangId: customerId,
      tenKhachHang: customer?.tenKhachHang || "Khách hàng",
      soDienThoai: customer?.soDienThoai || "",
      hopDongId: reservedPerm.hopDongId || null,
      maHopDong: reservedPerm.maHopDong || "",
      programId: program._id,
      programTitle: program.title,
      programCode: program.code,
      prizeId: chosenPrize._id,
      prizeName: chosenPrize.name,
      prizeType: chosenPrize.prizeType,
      valueText: chosenPrize.valueText || "",
      prizeIcon: chosenPrize.icon || "🎁",
      prizeColor: chosenPrize.color || "#d4af37",
      claimCode,
      voucherId: issuedVoucherId || chosenPrize.voucherId || null,
      voucherCode: issuedVoucherCode,
      redemptionStatus,
      drawnAt: new Date()
    });

    await resultDoc.save();

    if (issuedVoucherId && issuedVoucherCode) {
      try {
        await Voucher.updateOne(
          { _id: issuedVoucherId, "generatedCodes.code": issuedVoucherCode },
          { $set: { "generatedCodes.$.luckyDrawResultId": resultDoc._id } }
        );
      } catch (_) {}
    }

    const prizeIndex = activePrizesOrdered.findIndex(
      (p) => String(p._id) === String(chosenPrize._id)
    );
    const remainingSpins = Math.max(
      0,
      Number(updatedPermission.totalSpins || 0) - Number(updatedPermission.usedSpins || 0)
    );

    const latestProgram = await LuckyDrawProgram.findById(programId);
    const updatedPrizes = (latestProgram?.prizes || [])
      .filter((p) => p.isActive !== false)
      .sort((a, b) => (a.order || 0) - (b.order || 0))
      .map(formatPrizeForCustomer);

    try {
      const socketUtil = require("../socket");
      const io = socketUtil.getIO && socketUtil.getIO();
      if (io) {
        io.emit("lucky_draw_result", {
          programId: String(program._id),
          programTitle: program.title,
          tenKhachHang: customer?.tenKhachHang || "Khách hàng",
          prizeName: chosenPrize.name,
          prizeType: chosenPrize.prizeType,
          drawnAt: resultDoc.drawnAt
        });
      }
    } catch (_) {}

    return success(res, "Bốc thăm thành công!", {
      result: resultDoc,
      prize: formatPrizeForCustomer(chosenPrize),
      prizeIndex: prizeIndex >= 0 ? prizeIndex : 0,
      totalSpins: updatedPermission.totalSpins,
      usedSpins: updatedPermission.usedSpins,
      remainingSpins,
      prizes: updatedPrizes
    });
  } catch (err) {
    console.error("Lỗi spinCustomerProgram:", err);
    if (reservedPerm?._id) {
      try {
        await LuckyDrawPermission.updateOne({ _id: reservedPerm._id }, { $inc: { usedSpins: -1 } });
      } catch (_) {}
    }
    return error(res, err.message, 500);
  }
};

exports.getCustomerRewards = async (req, res) => {
  try {
    const customerId = resolveCustomerIdFromRequest(req);
    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId)) {
      return error(res, "Không xác định được tài khoản khách hàng", 401);
    }

    const rewards = await LuckyDrawResult.find({ khachHangId: customerId })
      .sort({ drawnAt: -1 })
      .limit(100);

    return success(res, "Lấy ví quà tặng thành công", {
      rewards,
      summary: {
        totalDraws: rewards.length,
        wonPrizes: rewards.filter((r) => r.prizeType !== "no_prize").length,
        unclaimed: rewards.filter((r) => r.redemptionStatus === "unclaimed").length,
        redeemed: rewards.filter((r) => r.redemptionStatus === "redeemed").length
      }
    });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.getProgramWinners = async (req, res) => {
  try {
    const { programId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(programId)) {
      return error(res, "ID chương trình không hợp lệ", 400);
    }

    const program = await LuckyDrawProgram.findById(programId).select("showWinnerTicker title");
    if (!program || program.showWinnerTicker === false) {
      return success(res, "Danh sách trống", { winners: [] });
    }

    const rows = await LuckyDrawResult.find({
      programId,
      prizeType: { $nin: ["no_prize"] },
      redemptionStatus: { $ne: "cancelled" }
    })
      .sort({ drawnAt: -1 })
      .limit(15)
      .select("tenKhachHang soDienThoai prizeName valueText prizeIcon drawnAt");

    const winners = rows.map((r) => ({
      _id: r._id,
      tenKhachHang: r.tenKhachHang || "Khách hàng",
      maskedPhone: maskPhone(r.soDienThoai),
      prizeName: r.prizeName,
      valueText: r.valueText,
      prizeIcon: r.prizeIcon,
      drawnAt: r.drawnAt
    }));

    return success(res, "Lấy bảng vinh danh thành công", { winners });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

// =======================================================
// ADMIN ENDPOINTS (Trang Quản Trị)
// =======================================================

exports.adminListPrograms = async (req, res) => {
  try {
    const { keyword, status } = req.query;
    const query = {};
    if (keyword && keyword.trim()) {
      const kw = keyword.trim();
      query.$or = [
        { title: { $regex: kw, $options: "i" } },
        { code: { $regex: kw, $options: "i" } },
        { description: { $regex: kw, $options: "i" } }
      ];
    }
    if (status && status !== "all") {
      query.status = status;
    }

    const programs = await LuckyDrawProgram.find(query).sort({ createdAt: -1 });
    const [permAgg, resultAgg] = await Promise.all([
      LuckyDrawPermission.aggregate([
        {
          $group: {
            _id: "$programId",
            grantedCustomers: { $sum: 1 },
            enabledCustomers: { $sum: { $cond: ["$isEnabled", 1, 0] } },
            totalSpinsGranted: { $sum: "$totalSpins" },
            totalSpinsUsed: { $sum: "$usedSpins" }
          }
        }
      ]),
      LuckyDrawResult.aggregate([
        {
          $group: {
            _id: "$programId",
            totalResults: { $sum: 1 },
            wonCount: {
              $sum: { $cond: [{ $ne: ["$prizeType", "no_prize"] }, 1, 0] }
            },
            redeemedCount: {
              $sum: { $cond: [{ $eq: ["$redemptionStatus", "redeemed"] }, 1, 0] }
            }
          }
        }
      ])
    ]);

    const permMap = new Map(permAgg.map((x) => [String(x._id), x]));
    const resMap = new Map(resultAgg.map((x) => [String(x._id), x]));

    const enriched = programs.map((p) => {
      const pObj = p.toObject();
      const ps = permMap.get(String(p._id)) || {};
      const rs = resMap.get(String(p._id)) || {};
      return {
        ...pObj,
        stats: {
          grantedCustomers: ps.grantedCustomers || 0,
          enabledCustomers: ps.enabledCustomers || 0,
          totalSpinsGranted: ps.totalSpinsGranted || 0,
          totalSpinsUsed: ps.totalSpinsUsed || 0,
          totalResults: rs.totalResults || 0,
          wonCount: rs.wonCount || 0,
          redeemedCount: rs.redeemedCount || 0
        }
      };
    });

    return success(res, "Lấy danh sách chương trình bốc thăm thành công", {
      programs: enriched
    });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminCreateProgram = async (req, res) => {
  try {
    const {
      code,
      title,
      description,
      bannerImage,
      theme,
      gameMode,
      status,
      startDate,
      endDate,
      requireExplicitGrant,
      scopeType,
      boundContracts,
      showWinnerTicker,
      prizes
    } = req.body || {};

    if (!title || !String(title).trim()) {
      return error(res, "Vui lòng nhập tên chương trình bốc thăm", 400);
    }

    const finalCode = (code && String(code).trim()
      ? String(code).trim().toUpperCase()
      : `SPIN-${generateRandomCode(5)}`
    ).replace(/\s+/g, "-");

    const existing = await LuckyDrawProgram.findOne({ code: finalCode });
    if (existing) {
      return error(res, `Mã chương trình "${finalCode}" đã tồn tại`, 400);
    }

    const normalizedPrizes = normalizePrizesPayload(prizes, []);
    if (normalizedPrizes.length === 0) {
      return error(res, "Mỗi phiên chương trình cần ít nhất 1 thành phần trúng thưởng", 400);
    }

    const program = new LuckyDrawProgram({
      code: finalCode,
      title: String(title).trim(),
      description: String(description || "").trim(),
      bannerImage: bannerImage || "",
      theme: theme || "luxury-gold",
      gameMode: gameMode || "wheel",
      status: status || "active",
      startDate: startDate || null,
      endDate: endDate || null,
      requireExplicitGrant: requireExplicitGrant !== false,
      scopeType: scopeType === "contract_bound" ? "contract_bound" : "general",
      boundContracts: Array.isArray(boundContracts) ? boundContracts : [],
      showWinnerTicker: showWinnerTicker !== false,
      prizes: normalizedPrizes,
      createdBy: req.user?.fullname || req.user?.username || "Quản trị viên"
    });

    await program.save();
    createLog({
      action: `Tạo chương trình bốc thăm (${program.title})`,
      req,
      details: { code: program.code, prizeCount: program.prizes.length, gameMode: program.gameMode }
    });

    return success(res, "Tạo chương trình bốc thăm thành công!", { program });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminUpdateProgram = async (req, res) => {
  try {
    const { id } = req.params;
    const program = await LuckyDrawProgram.findById(id);
    if (!program) {
      return error(res, "Không tìm thấy chương trình bốc thăm", 404);
    }

    const {
      code,
      title,
      description,
      bannerImage,
      theme,
      gameMode,
      status,
      startDate,
      endDate,
      requireExplicitGrant,
      scopeType,
      boundContracts,
      showWinnerTicker,
      prizes
    } = req.body || {};

    if (code && String(code).trim().toUpperCase() !== program.code) {
      const nextCode = String(code).trim().toUpperCase().replace(/\s+/g, "-");
      const dup = await LuckyDrawProgram.findOne({ code: nextCode, _id: { $ne: id } });
      if (dup) return error(res, `Mã chương trình "${nextCode}" đã tồn tại`, 400);
      program.code = nextCode;
    }

    if (title !== undefined) program.title = String(title).trim();
    if (description !== undefined) program.description = String(description || "").trim();
    if (bannerImage !== undefined) program.bannerImage = bannerImage || "";
    if (theme !== undefined) program.theme = theme;
    if (gameMode !== undefined) program.gameMode = gameMode;
    if (status !== undefined) program.status = status;
    if (startDate !== undefined) program.startDate = startDate || null;
    if (endDate !== undefined) program.endDate = endDate || null;
    if (requireExplicitGrant !== undefined) program.requireExplicitGrant = Boolean(requireExplicitGrant);
    if (scopeType !== undefined) program.scopeType = scopeType === "contract_bound" ? "contract_bound" : "general";
    if (Array.isArray(boundContracts)) program.boundContracts = boundContracts;
    if (showWinnerTicker !== undefined) program.showWinnerTicker = Boolean(showWinnerTicker);

    if (Array.isArray(prizes)) {
      const normalizedPrizes = normalizePrizesPayload(prizes, program.prizes);
      if (normalizedPrizes.length === 0) {
        return error(res, "Chương trình phải có ít nhất 1 thành phần giải thưởng", 400);
      }
      program.prizes = normalizedPrizes;
    }

    await program.save();
    createLog({
      action: `Cập nhật chương trình bốc thăm (${program.title})`,
      req,
      details: { code: program.code, status: program.status, prizeCount: program.prizes.length }
    });

    return success(res, "Cập nhật chương trình bốc thăm thành công!", { program });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminToggleProgramStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body || {};
    const program = await LuckyDrawProgram.findById(id);
    if (!program) return error(res, "Không tìm thấy chương trình", 404);

    if (status && ["draft", "active", "paused", "ended"].includes(status)) {
      program.status = status;
    } else {
      program.status = program.status === "active" ? "paused" : "active";
    }
    await program.save();

    return success(res, "Đã cập nhật trạng thái chương trình", { program });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminDeleteProgram = async (req, res) => {
  try {
    const { id } = req.params;
    const usedCount = await LuckyDrawResult.countDocuments({ programId: id });
    if (usedCount > 0) {
      return error(res, `Chương trình đã có ${usedCount} lượt quay, không thể xóa! Hãy chuyển sang trạng thái "Tạm dừng" hoặc "Đã kết thúc".`, 400);
    }

    await LuckyDrawPermission.deleteMany({ programId: id });
    const deleted = await LuckyDrawProgram.findByIdAndDelete(id);
    if (!deleted) return error(res, "Không tìm thấy chương trình", 404);

    createLog({
      action: `Xóa chương trình bốc thăm (${deleted.title})`,
      req,
      details: { code: deleted.code }
    });

    return success(res, "Đã xóa chương trình bốc thăm", { deletedId: id });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminListPermissions = async (req, res) => {
  try {
    const { programId, khachHangId, keyword } = req.query;
    const query = {};
    if (programId && mongoose.Types.ObjectId.isValid(programId)) query.programId = programId;
    if (khachHangId && mongoose.Types.ObjectId.isValid(khachHangId)) query.khachHangId = khachHangId;

    let permissions = await LuckyDrawPermission.find(query)
      .populate("khachHangId", "tenKhachHang soDienThoai facebookId diaChi")
      .populate("programId", "title code gameMode status")
      .sort({ updatedAt: -1 })
      .limit(300);

    if (keyword && keyword.trim()) {
      const kw = keyword.trim().toLowerCase();
      permissions = permissions.filter((p) => {
        const name = (p.khachHangId?.tenKhachHang || "").toLowerCase();
        const phone = (p.khachHangId?.soDienThoai || "").toLowerCase();
        const maHD = (p.maHopDong || "").toLowerCase();
        const progTitle = (p.programId?.title || "").toLowerCase();
        return name.includes(kw) || phone.includes(kw) || maHD.includes(kw) || progTitle.includes(kw);
      });
    }

    return success(res, "Lấy danh sách cấp phép thành công", { permissions });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminGetCustomerPermissions = async (req, res) => {
  try {
    const { customerId } = req.params;
    const { maHopDong } = req.query;
    if (!mongoose.Types.ObjectId.isValid(customerId)) {
      return error(res, "ID khách hàng không hợp lệ", 400);
    }

    const permQuery = { khachHangId: customerId };
    if (maHopDong !== undefined) {
      permQuery.$or = [{ maHopDong: String(maHopDong).trim() }, { maHopDong: "" }];
    }

    const [customer, programs, permissions, results] = await Promise.all([
      KhachHang.findById(customerId).select("tenKhachHang soDienThoai facebookId"),
      LuckyDrawProgram.find({ status: { $ne: "ended" } }).sort({ createdAt: -1 }),
      LuckyDrawPermission.find(permQuery),
      LuckyDrawResult.find({ khachHangId: customerId }).sort({ drawnAt: -1 }).limit(100)
    ]);

    if (!customer) return error(res, "Không tìm thấy khách hàng", 404);

    // Ưu tiên permission khớp đúng maHopDong nếu đang xem từ Hợp đồng
    const permMap = new Map();
    permissions.forEach((p) => {
      const key = String(p.programId);
      const existing = permMap.get(key);
      if (!existing || (maHopDong && p.maHopDong === String(maHopDong).trim())) {
        permMap.set(key, p);
      }
    });

    const items = programs.map((prog) => {
      const perm = permMap.get(String(prog._id));
      return {
        programId: prog._id,
        code: prog.code,
        title: prog.title,
        gameMode: prog.gameMode,
        scopeType: prog.scopeType || "general",
        status: prog.status,
        prizeCount: (prog.prizes || []).filter((pr) => pr.isActive !== false).length,
        permission: perm || null
      };
    });

    return success(res, "Lấy quyền bốc thăm của khách hàng thành công", {
      customer,
      items,
      results
    });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.grantContractLuckyDrawInternal = async ({
  khachHangId,
  programId,
  hopDongId,
  maHopDong,
  totalSpins = 1,
  grantReason = "",
  grantedBy = "Nhân viên"
}) => {
  await ensurePermissionIndexes();
  if (!khachHangId || !programId || !mongoose.Types.ObjectId.isValid(programId)) return null;
  const program = await LuckyDrawProgram.findById(programId);
  if (!program) return null;

  const cleanMaHD = String(maHopDong || "").trim();
  const spinsNum = Math.max(1, Math.floor(Number(totalSpins) || 1));

  let perm = await LuckyDrawPermission.findOne({
    khachHangId,
    programId,
    maHopDong: cleanMaHD
  });
  if (!perm) {
    perm = new LuckyDrawPermission({
      khachHangId,
      programId,
      hopDongId: hopDongId && mongoose.Types.ObjectId.isValid(hopDongId) ? hopDongId : null,
      maHopDong: cleanMaHD,
      isEnabled: true,
      totalSpins: spinsNum,
      usedSpins: 0,
      grantReason: grantReason || (cleanMaHD ? `Ưu đãi Hợp đồng #${cleanMaHD}` : "Đặc quyền khách hàng"),
      grantedBy
    });
  } else {
    perm.isEnabled = true;
    perm.totalSpins = Math.max(Number(perm.usedSpins || 0), spinsNum);
    if (hopDongId) perm.hopDongId = hopDongId;
    if (grantReason) perm.grantReason = grantReason;
    perm.grantedBy = grantedBy;
  }
  await perm.save();

  if (cleanMaHD) {
    const alreadyBound = (program.boundContracts || []).some((b) => b.maHopDong === cleanMaHD);
    if (!alreadyBound) {
      const cust = await KhachHang.findById(khachHangId).select("tenKhachHang");
      program.boundContracts.push({
        hopDongId: hopDongId || null,
        maHopDong: cleanMaHD,
        tenKhachHang: cust?.tenKhachHang || ""
      });
      await program.save();
    }
  }
  return perm;
};

exports.adminGrantPermission = async (req, res) => {
  try {
    await ensurePermissionIndexes();
    const {
      khachHangId,
      khachHangIds,
      programId,
      hopDongId,
      maHopDong,
      totalSpins,
      mode = "set", // 'set' | 'add'
      isEnabled = true,
      grantReason = "",
      expiresAt = null
    } = req.body || {};

    if (!programId || !mongoose.Types.ObjectId.isValid(programId)) {
      return error(res, "Vui lòng chọn chương trình bốc thăm hợp lệ", 400);
    }

    const program = await LuckyDrawProgram.findById(programId);
    if (!program) return error(res, "Không tìm thấy chương trình bốc thăm", 404);

    const targetIds = Array.isArray(khachHangIds) && khachHangIds.length > 0
      ? khachHangIds
      : (khachHangId ? [khachHangId] : []);

    const validIds = targetIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
    if (validIds.length === 0) {
      return error(res, "Vui lòng chọn ít nhất 1 khách hàng để cấp phép", 400);
    }

    const cleanMaHD = String(maHopDong || "").trim();
    const spinsNum = Math.max(0, Math.floor(Number(totalSpins !== undefined ? totalSpins : 1)));
    const grantedBy = req.user?.fullname || req.user?.username || "Quản trị viên";

    const savedPermissions = [];
    for (const cId of validIds) {
      let perm = await LuckyDrawPermission.findOne({ khachHangId: cId, programId, maHopDong: cleanMaHD });
      if (!perm) {
        perm = new LuckyDrawPermission({
          khachHangId: cId,
          programId,
          hopDongId: hopDongId && mongoose.Types.ObjectId.isValid(hopDongId) ? hopDongId : null,
          maHopDong: cleanMaHD,
          isEnabled: Boolean(isEnabled),
          totalSpins: spinsNum,
          usedSpins: 0,
          grantReason: String(grantReason || "").trim(),
          grantedBy,
          expiresAt: expiresAt || null
        });
      } else {
        perm.isEnabled = Boolean(isEnabled);
        if (mode === "add") {
          perm.totalSpins = Number(perm.totalSpins || 0) + spinsNum;
        } else {
          perm.totalSpins = Math.max(Number(perm.usedSpins || 0), spinsNum);
        }
        if (hopDongId && mongoose.Types.ObjectId.isValid(hopDongId)) perm.hopDongId = hopDongId;
        if (cleanMaHD) perm.maHopDong = cleanMaHD;
        if (grantReason !== undefined) perm.grantReason = String(grantReason || "").trim();
        if (expiresAt !== undefined) perm.expiresAt = expiresAt || null;
        perm.grantedBy = grantedBy;
      }
      await perm.save();
      savedPermissions.push(perm);

      if (cleanMaHD) {
        const alreadyBound = (program.boundContracts || []).some((b) => b.maHopDong === cleanMaHD);
        if (!alreadyBound) {
          const cust = await KhachHang.findById(cId).select("tenKhachHang");
          program.boundContracts.push({
            hopDongId: hopDongId && mongoose.Types.ObjectId.isValid(hopDongId) ? hopDongId : null,
            maHopDong: cleanMaHD,
            tenKhachHang: cust?.tenKhachHang || ""
          });
        }
      }
    }

    if (cleanMaHD) {
      await program.save();
    }

    createLog({
      action: `Cấp phép bốc thăm (${program.title}) cho ${validIds.length} khách hàng`,
      req,
      details: { programId, programTitle: program.title, totalSpins: spinsNum, mode, maHopDong }
    });

    return success(res, `Đã cấp phép chương trình "${program.title}" thành công!`, {
      permissions: savedPermissions
    });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminUpdatePermission = async (req, res) => {
  try {
    const { id } = req.params;
    const { isEnabled, totalSpins, grantReason, expiresAt, maHopDong } = req.body || {};

    const perm = await LuckyDrawPermission.findById(id);
    if (!perm) return error(res, "Không tìm thấy bản ghi cấp phép", 404);

    if (isEnabled !== undefined) perm.isEnabled = Boolean(isEnabled);
    if (totalSpins !== undefined) {
      perm.totalSpins = Math.max(Number(perm.usedSpins || 0), Math.floor(Number(totalSpins) || 0));
    }
    if (grantReason !== undefined) perm.grantReason = String(grantReason || "").trim();
    if (expiresAt !== undefined) perm.expiresAt = expiresAt || null;
    if (maHopDong !== undefined) perm.maHopDong = maHopDong || "";

    await perm.save();
    return success(res, "Cập nhật quyền bốc thăm thành công", { permission: perm });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminRemovePermission = async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await LuckyDrawPermission.findByIdAndDelete(id);
    if (!deleted) return error(res, "Không tìm thấy bản ghi cấp phép", 404);
    return success(res, "Đã thu hồi quyền bốc thăm", { deletedId: id });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminListResults = async (req, res) => {
  try {
    const { programId, redemptionStatus, keyword } = req.query;
    const query = {};
    if (programId && mongoose.Types.ObjectId.isValid(programId)) query.programId = programId;
    if (redemptionStatus && redemptionStatus !== "all") query.redemptionStatus = redemptionStatus;
    if (keyword && keyword.trim()) {
      const kw = keyword.trim();
      query.$or = [
        { claimCode: { $regex: kw, $options: "i" } },
        { voucherCode: { $regex: kw, $options: "i" } },
        { tenKhachHang: { $regex: kw, $options: "i" } },
        { soDienThoai: { $regex: kw, $options: "i" } },
        { maHopDong: { $regex: kw, $options: "i" } },
        { prizeName: { $regex: kw, $options: "i" } }
      ];
    }

    const results = await LuckyDrawResult.find(query)
      .sort({ drawnAt: -1 })
      .limit(300);

    return success(res, "Lấy lịch sử bốc thăm thành công", { results });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminRedeemResult = async (req, res) => {
  try {
    const { id } = req.params;
    const { redeemedNote = "", appliedMaHopDong = "" } = req.body || {};

    const resultDoc = await LuckyDrawResult.findById(id);
    if (!resultDoc) return error(res, "Không tìm thấy phiếu trúng thưởng", 404);
    if (resultDoc.prizeType === "no_prize") {
      return error(res, "Lượt quay không trúng thưởng không cần xác nhận trao quà", 400);
    }
    if (resultDoc.redemptionStatus === "redeemed") {
      return error(res, "Phần thưởng này đã được xác nhận trao trước đó", 400);
    }
    if (resultDoc.redemptionStatus === "cancelled") {
      return error(res, "Kết quả bốc thăm này đã bị hủy, không thể xác nhận trao quà", 400);
    }

    resultDoc.redemptionStatus = "redeemed";
    resultDoc.redeemedAt = new Date();
    resultDoc.redeemedBy = req.user?.fullname || req.user?.username || "Nhân viên";
    resultDoc.redeemedNote = String(redeemedNote || "").trim();
    if (appliedMaHopDong) resultDoc.appliedMaHopDong = String(appliedMaHopDong).trim();

    await resultDoc.save();

    createLog({
      action: `Xác nhận trao quà bốc thăm (${resultDoc.prizeName}) cho ${resultDoc.tenKhachHang}`,
      req,
      details: {
        claimCode: resultDoc.claimCode,
        appliedMaHopDong: resultDoc.appliedMaHopDong,
        redeemedNote: resultDoc.redeemedNote
      }
    });

    return success(res, "Đã xác nhận trao thưởng thành công!", { result: resultDoc });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminGetCustomerResults = async (req, res) => {
  try {
    const { customerId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(customerId)) {
      return error(res, "ID khách hàng không hợp lệ", 400);
    }
    const [permissions, results] = await Promise.all([
      LuckyDrawPermission.find({ khachHangId: customerId }).populate("programId", "title code gameMode status scopeType"),
      LuckyDrawResult.find({ khachHangId: customerId }).sort({ drawnAt: -1 }).limit(150)
    ]);
    return success(res, "Lấy kết quả bốc thăm khách hàng thành công", { permissions, results });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminGetContractLuckyDraw = async (req, res) => {
  try {
    const { maHopDong } = req.params;
    const cleanMaHD = String(maHopDong || "").trim();
    if (!cleanMaHD) return error(res, "Thiếu mã hợp đồng", 400);

    const HopDong = require("../models/hopDong.model");
    const contract = await HopDong.findOne({ maHopDong: cleanMaHD }).select("_id maHopDong khachHang1");
    const kh1Id = contract?.khachHang1 || null;

    const permQuery = kh1Id
      ? { $or: [{ maHopDong: cleanMaHD }, { hopDongId: contract._id }, { khachHangId: kh1Id, maHopDong: "" }] }
      : { maHopDong: cleanMaHD };

    const resultQuery = kh1Id
      ? { $or: [{ maHopDong: cleanMaHD }, { appliedMaHopDong: cleanMaHD }, { khachHangId: kh1Id }] }
      : { $or: [{ maHopDong: cleanMaHD }, { appliedMaHopDong: cleanMaHD }] };

    const [permissions, results] = await Promise.all([
      LuckyDrawPermission.find(permQuery)
        .populate("programId", "title code gameMode status scopeType prizes")
        .sort({ updatedAt: -1 }),
      LuckyDrawResult.find(resultQuery).sort({ drawnAt: -1 }).limit(100)
    ]);

    return success(res, "Lấy dữ liệu bốc thăm theo hợp đồng thành công", {
      maHopDong: cleanMaHD,
      permissions,
      results
    });
  } catch (err) {
    return error(res, err.message, 500);
  }
};

exports.adminCancelResult = async (req, res) => {
  try {
    const { id } = req.params;
    const { cancelReason = "", refundSpin = true, restoreStock = true } = req.body || {};

    if (!cancelReason || String(cancelReason).trim().length < 3) {
      return error(res, "Vui lòng nhập lý do hủy kết quả (tối thiểu 3 ký tự) để thông báo cho khách hàng", 400);
    }

    const resultDoc = await LuckyDrawResult.findById(id);
    if (!resultDoc) return error(res, "Không tìm thấy kết quả bốc thăm", 404);
    if (resultDoc.redemptionStatus === "cancelled") {
      return error(res, "Kết quả này đã bị hủy trước đó", 400);
    }

    const cleanReason = String(cancelReason).trim();

    // Kiểm tra và vô hiệu hóa mã Voucher con nếu có
    if (resultDoc.voucherCode) {
      const voucher = await Voucher.findOne({
        $or: [
          ...(resultDoc.voucherId ? [{ _id: resultDoc.voucherId }] : []),
          { "generatedCodes.code": resultDoc.voucherCode.toUpperCase() }
        ]
      });
      if (voucher && Array.isArray(voucher.generatedCodes)) {
        const subCode = voucher.generatedCodes.find(
          (c) => c.code.toUpperCase() === resultDoc.voucherCode.toUpperCase()
        );
        if (subCode) {
          if (subCode.isUsed) {
            return error(
              res,
              `Mã voucher "${resultDoc.voucherCode}" đang được sử dụng trên hợp đồng ${subCode.usedContract || ""}. Vui lòng gỡ mã voucher khỏi hợp đồng đó trước khi hủy kết quả!`,
              400
            );
          }
          subCode.isCancelled = true;
          subCode.cancelledAt = new Date();
          subCode.cancelReason = cleanReason;
          voucher.markModified("generatedCodes");
          await voucher.save();
        }
      }
    }

    // Hoàn lượt quay cho khách nếu được chọn
    let didRefundSpin = false;
    if (refundSpin && resultDoc.prizeType !== "extra_spin") {
      const perm = await LuckyDrawPermission.findOne({
        khachHangId: resultDoc.khachHangId,
        programId: resultDoc.programId,
        maHopDong: resultDoc.maHopDong || ""
      }) || await LuckyDrawPermission.findOne({
        khachHangId: resultDoc.khachHangId,
        programId: resultDoc.programId
      });

      if (perm && perm.usedSpins > 0) {
        perm.usedSpins = Math.max(0, perm.usedSpins - 1);
        await perm.save();
        didRefundSpin = true;
      }
    }

    // Hoàn tồn kho giải thưởng nếu có giới hạn số lượng
    let didRestoreStock = false;
    if (restoreStock && resultDoc.programId && resultDoc.prizeId) {
      const prog = await LuckyDrawProgram.findById(resultDoc.programId);
      if (prog && Array.isArray(prog.prizes)) {
        const prize = prog.prizes.id(resultDoc.prizeId);
        if (prize && prize.totalQuantity !== null && prize.totalQuantity !== undefined) {
          prize.remainingQuantity = Math.min(
            Number(prize.totalQuantity),
            Number(prize.remainingQuantity || 0) + 1
          );
          await prog.save();
          didRestoreStock = true;
        }
      }
    }

    resultDoc.redemptionStatus = "cancelled";
    resultDoc.cancelReason = cleanReason;
    resultDoc.cancelledAt = new Date();
    resultDoc.cancelledBy = req.user?.fullname || req.user?.username || "Quản trị viên";
    resultDoc.refundedSpin = didRefundSpin;
    resultDoc.restoredStock = didRestoreStock;

    await resultDoc.save();

    createLog({
      action: `Hủy kết quả bốc thăm (${resultDoc.prizeName}) của ${resultDoc.tenKhachHang}`,
      req,
      details: {
        resultId: resultDoc._id,
        claimCode: resultDoc.claimCode,
        voucherCode: resultDoc.voucherCode,
        cancelReason: cleanReason,
        refundedSpin: didRefundSpin,
        restoredStock: didRestoreStock
      }
    });

    try {
      const socketUtil = require("../socket");
      const io = socketUtil.getIO && socketUtil.getIO();
      if (io) {
        io.emit("lucky_draw_result_cancelled", {
          resultId: String(resultDoc._id),
          khachHangId: String(resultDoc.khachHangId),
          programTitle: resultDoc.programTitle,
          prizeName: resultDoc.prizeName,
          cancelReason: cleanReason,
          cancelledAt: resultDoc.cancelledAt
        });
      }
    } catch (_) {}

    return success(res, "Đã hủy kết quả bốc thăm và lưu thông báo cho khách hàng!", { result: resultDoc });
  } catch (err) {
    return error(res, err.message, 500);
  }
};
