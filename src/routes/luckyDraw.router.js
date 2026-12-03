const express = require("express");
const router = express.Router();
const luckyDrawService = require("../services/luckyDraw.service");
const authMiddleware = require("../middleware/auth.middleware");
const { requireAnyPermission } = require("../middleware/permission.middleware");

// ==========================================
// CUSTOMER PORTAL ROUTES (JWT KhachHang hoặc Staff test)
// ==========================================
router.get("/customer/my-programs", authMiddleware, luckyDrawService.getCustomerPrograms);
router.get("/customer/programs/:programId", authMiddleware, luckyDrawService.getCustomerProgramDetail);
router.post("/customer/spin", authMiddleware, luckyDrawService.spinCustomerProgram);
router.get("/customer/my-rewards", authMiddleware, luckyDrawService.getCustomerRewards);
router.get("/customer/winners/:programId", authMiddleware, luckyDrawService.getProgramWinners);

// ==========================================
// ADMIN / STUDIO MANAGEMENT ROUTES
// ==========================================
const ADMIN_MANAGE_PERMS = ["quanlyboctham", "quanlyvoucher"];
const ADMIN_GRANT_PERMS = ["quanlyboctham", "quanlyvoucher", "quanlykhachhang", "banhang"];

router.get("/admin/programs", authMiddleware, requireAnyPermission(ADMIN_GRANT_PERMS), luckyDrawService.adminListPrograms);
router.post("/admin/programs/create", authMiddleware, requireAnyPermission(ADMIN_MANAGE_PERMS), luckyDrawService.adminCreateProgram);
router.put("/admin/programs/:id", authMiddleware, requireAnyPermission(ADMIN_MANAGE_PERMS), luckyDrawService.adminUpdateProgram);
router.patch("/admin/programs/:id/status", authMiddleware, requireAnyPermission(ADMIN_MANAGE_PERMS), luckyDrawService.adminToggleProgramStatus);
router.delete("/admin/programs/:id", authMiddleware, requireAnyPermission(ADMIN_MANAGE_PERMS), luckyDrawService.adminDeleteProgram);

router.get("/admin/permissions", authMiddleware, requireAnyPermission(ADMIN_GRANT_PERMS), luckyDrawService.adminListPermissions);
router.get("/admin/permissions/customer/:customerId", authMiddleware, requireAnyPermission(ADMIN_GRANT_PERMS), luckyDrawService.adminGetCustomerPermissions);
router.post("/admin/permissions/grant", authMiddleware, requireAnyPermission(ADMIN_GRANT_PERMS), luckyDrawService.adminGrantPermission);
router.patch("/admin/permissions/:id", authMiddleware, requireAnyPermission(ADMIN_GRANT_PERMS), luckyDrawService.adminUpdatePermission);
router.delete("/admin/permissions/:id", authMiddleware, requireAnyPermission(ADMIN_GRANT_PERMS), luckyDrawService.adminRemovePermission);

router.get("/admin/results", authMiddleware, requireAnyPermission(ADMIN_GRANT_PERMS), luckyDrawService.adminListResults);
router.get("/admin/results/by-customer/:customerId", authMiddleware, requireAnyPermission(ADMIN_GRANT_PERMS), luckyDrawService.adminGetCustomerResults);
router.get("/admin/results/by-contract/:maHopDong", authMiddleware, requireAnyPermission(ADMIN_GRANT_PERMS), luckyDrawService.adminGetContractLuckyDraw);
router.patch("/admin/results/:id/redeem", authMiddleware, requireAnyPermission(ADMIN_GRANT_PERMS), luckyDrawService.adminRedeemResult);
router.patch("/admin/results/:id/cancel", authMiddleware, requireAnyPermission(ADMIN_GRANT_PERMS), luckyDrawService.adminCancelResult);

module.exports = router;
