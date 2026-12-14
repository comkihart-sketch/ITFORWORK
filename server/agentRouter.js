const express = require('express');

/**
 * Get current date strings strictly in Thailand timezone (UTC+7),
 * so Vercel (UTC) and local Windows always agree on "today" and "tomorrow".
 */
function getThailandDates(offsetDays = 0) {
  const bkkMs = Date.now() + 7 * 60 * 60 * 1000 + offsetDays * 24 * 60 * 60 * 1000;
  const d = new Date(bkkMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return {
    month: `${yyyy}-${mm}`,
    date: `${yyyy}-${mm}-${dd}`,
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
        today: getThailandDates(0).date,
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

  // Level 1: Compact JSON summary (supports any date in the month + Thailand UTC+7)
  router.get('/summary', async (req, res) => {
    try {
      const todayInfo = getThailandDates(0);
      const tomorrowInfo = getThailandDates(1);
      const requestedMonth =
        typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month)
          ? req.query.month
          : todayInfo.month;

      const [users, shifts, shiftTypes, swaps, holidays] = await Promise.all([
        dbAdapter.getAllUsers(),
        dbAdapter.getShifts(requestedMonth),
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

      // Compact map for every day in the month so Friday can answer ANY date (e.g. "วันที่ 15", "พรุ่งนี้")
      const rosterByDate = {};
      for (const s of shifts || []) {
        const dateKey = String(s.shift_date).slice(0, 10);
        if (!rosterByDate[dateKey]) rosterByDate[dateKey] = [];
        const userName = userMap.get(s.user_id) || String(s.user_id);
        const shiftName = typeMap.get(s.shift_type_id) || String(s.shift_type_id);
        rosterByDate[dateKey].push(
          s.note ? `${userName}: ${shiftName} (${s.note})` : `${userName}: ${shiftName}`
        );
      }

      const pendingSwaps = (swaps || []).filter((s) => s.status === 'PENDING');
      const monthHolidays = (holidays || [])
        .filter((h) => String(h.holiday_date).startsWith(requestedMonth))
        .map((h) => ({
          date: String(h.holiday_date).slice(0, 10),
          name: h.name,
        }));

      res.json({
        ok: true,
        timezone: 'Asia/Bangkok',
        today: todayInfo.date,
        tomorrow: tomorrowInfo.date,
        month: requestedMonth,
        todayRoster: rosterByDate[todayInfo.date] || [],
        tomorrowRoster: rosterByDate[tomorrowInfo.date] || [],
        rosterByDate,
        holidays: monthHolidays,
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
      const { month, date: today } = getThailandDates(0);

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
