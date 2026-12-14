const express = require('express');

function getTodayStrings() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return {
    month: `${yyyy}-${mm}`,
    today: `${yyyy}-${mm}-${dd}`,
  };
}

module.exports = function createAgentRouter({ dbAdapter, bearerToken }) {
  const router = express.Router();

  // Optional Bearer Token check if AGENT_API_TOKEN is set
  router.use((req, res, next) => {
    if (!bearerToken) return next();
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${bearerToken}`) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
    return next();
  });

  // Level 2 / Health: 0-token runtime status
  router.get('/status', async (_req, res) => {
    try {
      const swaps = await dbAdapter.getSwaps();
      const pendingSwapsCount = Array.isArray(swaps)
        ? swaps.filter((s) => s.status === 'PENDING').length
        : 0;

      res.json({
        ok: true,
        status: 'online',
        project: 'ShiftFlow Department Roster',
        dbMode: dbAdapter.isSupabase ? 'supabase' : 'sqlite',
        discordConfigured: Boolean(
          process.env.DISCORD_BOT_TOKEN && process.env.DISCORD_CHANNEL_ID
        ),
        pendingSwapsCount,
        uptimeSeconds: Math.floor(process.uptime()),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Level 1: Compact JSON summary for Gemini Flash-Lite voice response
  router.get('/summary', async (_req, res) => {
    try {
      const { month, today } = getTodayStrings();
      const [users, shifts, shiftTypes, swaps, holidays] = await Promise.all([
        dbAdapter.getAllUsers(),
        dbAdapter.getShifts(month),
        dbAdapter.getShiftTypes(),
        dbAdapter.getSwaps(),
        dbAdapter.getHolidays(),
      ]);

      const userMap = new Map(
        (users || []).map((u) => [u.id, u.full_name || u.name || u.username])
      );
      const typeMap = new Map(
        (shiftTypes || []).map((t) => [t.id, t.name || t.code])
      );

      const todayShifts = (shifts || [])
        .filter((s) => String(s.shift_date).startsWith(today))
        .map((s) => ({
          user: userMap.get(s.user_id) || s.user_id,
          shift: typeMap.get(s.shift_type_id) || s.shift_type_id,
          note: s.note || null,
        }));

      const pendingSwaps = (swaps || []).filter((s) => s.status === 'PENDING');
      const todayHoliday = (holidays || []).find((h) =>
        String(h.holiday_date).startsWith(today)
      );

      res.json({
        ok: true,
        date: today,
        holiday: todayHoliday ? todayHoliday.name : null,
        todayRosterCount: todayShifts.length,
        todayRoster: todayShifts,
        pendingSwapsCount: pendingSwaps.length,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Level 2: Deterministic actions (0-token)
  router.post('/action', async (req, res) => {
    try {
      const { action } = req.body || {};
      const { month, today } = getTodayStrings();

      if (action === 'check_today_roster') {
        const [users, shifts, shiftTypes] = await Promise.all([
          dbAdapter.getAllUsers(),
          dbAdapter.getShifts(month),
          dbAdapter.getShiftTypes(),
        ]);
        const userMap = new Map(
          (users || []).map((u) => [u.id, u.full_name || u.name || u.username])
        );
        const typeMap = new Map(
          (shiftTypes || []).map((t) => [t.id, t.name || t.code])
        );
        const todayShifts = (shifts || [])
          .filter((s) => String(s.shift_date).startsWith(today))
          .map(
            (s) =>
              `${userMap.get(s.user_id) || s.user_id} (${typeMap.get(s.shift_type_id) || s.shift_type_id})`
          );

        const message = todayShifts.length
          ? `เวรวันนี้ (${today}) มี ${todayShifts.join(', ')} ครับ`
          : `วันนี้ (${today}) ยังไม่มีรายการลงเวรครับ`;

        return res.json({ ok: true, message, data: todayShifts });
      }

      if (action === 'list_pending_swaps') {
        const swaps = await dbAdapter.getSwaps();
        const pending = (swaps || []).filter((s) => s.status === 'PENDING');
        const message = pending.length
          ? `มีคำขอสลับเวรค้างอนุมัติ ${pending.length} รายการครับ`
          : 'ไม่มีคำขอสลับเวรค้างอนุมัติครับ';

        return res.json({ ok: true, message, data: pending });
      }

      return res.status(400).json({
        ok: false,
        message: `ไม่รู้จักคำสั่ง ${action || '(empty)'}`,
      });
    } catch (err) {
      return res.status(500).json({ ok: false, message: err.message });
    }
  });

  return router;
};
