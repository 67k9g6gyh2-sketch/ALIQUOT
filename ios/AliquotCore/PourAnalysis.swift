import Foundation

/// How you poured, from the weight stream of a scale under the dripper — port of core.js `pourAnalysis`,
/// `pourVsPulses` and `pourByStage` (fixtures/pour.json checks parity).
///
/// PROVISIONAL thresholds for a gooseneck pour sampled at ~10 Hz (TIMEMORE sends every 100 ms):
///  - water poured into a dripper standing on the scale only adds weight, and no kettle pours 30 g/s:
///    a fall, or a faster rise, is a step (tare, vessel lifted or set down), allowed 0.5 s to settle and
///    taken out of the running total ("water in");
///  - flow rate = least-squares slope of water-in over a centred 1 s window;
///  - a pour starts when the rate stays ≥ 1 g/s for 0.3 s and ends when it stays < 0.4 g/s for 0.6 s;
///    pauses under 1.5 s are one pour; edges are placed where water-in moves by 0.3 g.
public enum PourAnalysis {
    public static let minDtMs = 50.0, stepRiseGrams = 2.0, stepRiseRateGPerS = 30.0, stepDropGrams = 0.8, settleMs = 500.0
    public static let rateWindowMs = 1000.0, onRateGPerS = 1.0, offRateGPerS = 0.4, onHoldMs = 300.0, offHoldMs = 600.0
    public static let edgeGrams = 0.3, mergeGapMs = 1500.0, minPourGrams = 2.0, minPourMs = 500.0, tareZeroGrams = 1.0
    public static let maxSeriesPoints = 400
    public static let planMatchWindowSec = (-15.0, 25.0)

    public struct Pour: Equatable {
        public let startAt: Double, endAt: Double, grams: Double, seconds: Double, meanRate: Double, peakRate: Double
        public let steadinessPercent: Double?
        public let ongoing: Bool
    }
    public struct Step: Equatable {
        public let at: Double, endAt: Double, before: Double, after: Double, delta: Double
        public let kind: String        // tare | lifted | placed
    }
    public struct Point: Equatable { public let at: Double, waterIn: Double, rate: Double, reading: Double }
    public struct Summary: Equatable {
        public let pours: Int, pouredGrams: Double, waterInGrams: Double, pouringSec: Double
        public let meanRate: Double?, peakRate: Double?
        public let pausesSec: [Double]
        public let steps: Int, durationSec: Double, samples: Int
    }
    public struct Live: Equatable { public let at: Double, reading: Double, waterIn: Double, rate: Double, pouring: Bool, settling: Bool }

    public struct Result {
        public var ok = false
        public var reason: String? = nil
        public var pours: [Pour] = []
        public var steps: [Step] = []
        public var series: [Point] = []
        public var summary: Summary? = nil
        public var live: Live? = nil
        fileprivate var tAbs: [Double] = []
        fileprivate var water: [Double] = []

        /// Water in at an absolute time (linear between readings; flat outside the trace).
        public func pouredAt(_ at: Double) -> Double {
            let n = tAbs.count
            guard n > 0 else { return 0 }
            if !(at > tAbs[0]) { return water[0] }
            if at >= tAbs[n - 1] { return water[n - 1] }
            var a = 0, b = n - 1
            while b - a > 1 { let m = (a + b) >> 1; if tAbs[m] <= at { a = m } else { b = m } }
            return water[a] + (water[b] - water[a]) * (at - tAbs[a]) / (tAbs[b] - tAbs[a])
        }
    }

    static func median3(_ a: Double, _ b: Double, _ c: Double) -> Double { max(min(a, b), min(max(a, b), c)) }
    static func lsSlope(_ x: [Double], _ y: [Double], _ a: Int, _ b: Int) -> Double {
        let m = b - a + 1
        if m < 2 { return 0 }
        var sx = 0.0, sy = 0.0
        for q in a...b { sx += x[q]; sy += y[q] }
        let mx = sx / Double(m), my = sy / Double(m)
        var num = 0.0, den = 0.0
        for q in a...b { let dx = x[q] - mx; num += dx * (y[q] - my); den += dx * dx }
        return den > 0 ? num / den : 0
    }
    static func total(_ v: [Double]) -> Double { v.reduce(0, +) }

    public static func analyze(_ trace: ScaleTrace?) -> Result {
        var out = Result()
        guard let trace else { out.reason = "Not enough scale readings"; return out }
        let base = trace.startedAt.isFinite ? trace.startedAt : 0
        let pts = trace.samples.enumerated().compactMap { (i, p) -> (Double, Double, Int)? in
            guard p.count >= 2, p[0].isFinite, p[1].isFinite else { return nil }
            return (p[0], p[1], i)
        }.sorted { $0.0 != $1.0 ? $0.0 < $1.0 : $0.2 < $1.2 }
        var sm: [(Double, Double)] = []
        for p in pts { if let last = sm.last, last.0 == p.0 { sm[sm.count - 1] = (p.0, p.1) } else { sm.append((p.0, p.1)) } }
        let n = sm.count
        if n < 5 { out.reason = "Not enough scale readings"; return out }
        let t = sm.map { $0.0 }
        var g = [Double](repeating: 0, count: n)
        for i in 0..<n { g[i] = (i == 0 || i == n - 1) ? sm[i].1 : median3(sm[i - 1].1, sm[i].1, sm[i + 1].1) }
        // 1. steps
        var fast = [Bool](repeating: false, count: n)
        for i in 1..<n {
            let d = g[i] - g[i - 1], dt = max(t[i] - t[i - 1], minDtMs)
            if d <= -stepDropGrams || (d >= stepRiseGrams && d * 1000 / dt >= stepRiseRateGPerS) { fast[i] = true }
        }
        var absorb = [Bool](repeating: false, count: n)
        var i = 1
        while i < n {
            if !fast[i] { i += 1; continue }
            let a = i - 1
            var until = t[i] + settleMs
            var j = i + 1
            while j < n && t[j] <= until { if fast[j] { until = t[j] + settleMs }; j += 1 }
            for k in (a + 1)..<j { absorb[k] = true }
            let before = g[a], after = g[j - 1], delta = after - before
            let kind = abs(after) <= tareZeroGrams && abs(before) > 3 ? "tare" : delta < 0 ? "lifted" : "placed"
            out.steps.append(Step(at: base + t[i], endAt: base + t[j - 1], before: before, after: after, delta: delta, kind: kind))
            i = j
        }
        // 2. water in
        var P = [Double](repeating: 0, count: n)
        for k in 1..<n { P[k] = P[k - 1] + (absorb[k] ? 0 : g[k] - g[k - 1]) }
        // 3. flow rate
        let ts = t.map { ($0 - t[0]) / 1000 }
        let half = rateWindowMs / 2000
        var rate = [Double](repeating: 0, count: n)
        var lo = 0, hi = 0
        for k in 0..<n {
            while ts[lo] < ts[k] - half { lo += 1 }
            if hi < k { hi = k }
            while hi + 1 < n && ts[hi + 1] <= ts[k] + half { hi += 1 }
            rate[k] = lsSlope(ts, P, lo, hi)
        }
        // 4. pours
        var segs: [(Int, Int, Bool)] = []
        var on = false, above = -1, below = -1, startIdx = -1, lastEnd = 0
        for k in 0..<n {
            let r = rate[k]
            if !on {
                if r >= onRateGPerS {
                    if above < 0 { above = k }
                    if t[k] - t[above] >= onHoldMs {
                        var s0 = above
                        while s0 > lastEnd && rate[s0 - 1] >= offRateGPerS { s0 -= 1 }
                        on = true; startIdx = s0; below = -1
                    }
                } else { above = -1 }
            } else if r < offRateGPerS {
                if below < 0 { below = k }
                if t[k] - t[below] >= offHoldMs { segs.append((startIdx, below, false)); lastEnd = below; on = false; above = -1; below = -1 }
            } else { below = -1 }
        }
        if on { segs.append((startIdx, below >= 0 ? below : n - 1, true)) }
        let edged: [(Int, Int, Bool)] = segs.map { (a, b, ongoing) in
            var s0 = a
            for k in a...b where P[k] - P[a] > edgeGrams { s0 = max(a, k - 1); break }
            var e0 = b
            if !ongoing { for k in stride(from: b, through: s0, by: -1) where P[b] - P[k] > edgeGrams { e0 = min(b, k + 1); break } }
            return (s0, e0, ongoing)
        }
        var merged: [(Int, Int, Bool)] = []
        for sg in edged {
            if let last = merged.last, t[sg.0] - t[last.1] < mergeGapMs { merged[merged.count - 1] = (last.0, sg.1, sg.2) } else { merged.append(sg) }
        }
        for (a, b, ongoing) in merged {
            let grams = P[b] - P[a], ms = t[b] - t[a]
            let tooSmall = ongoing ? grams < 0.5 : (grams < minPourGrams || ms < minPourMs)
            if tooSmall { continue }
            var peak = 0.0
            for k in a...b { peak = max(peak, rate[k]) }
            var mid: [Double] = []
            for k in a...b where ts[k] >= ts[a] + 0.5 && ts[k] <= ts[b] - 0.5 { mid.append(rate[k]) }
            var steadiness: Double? = nil
            if mid.count >= 4 {
                let mu = total(mid) / Double(mid.count)
                if mu > 0 { steadiness = 100 * (total(mid.map { ($0 - mu) * ($0 - mu) }) / Double(mid.count)).squareRoot() / mu }
            }
            out.pours.append(Pour(startAt: base + t[a], endAt: base + t[b], grams: grams, seconds: ms / 1000, meanRate: ms > 0 ? grams * 1000 / ms : 0,
                                  peakRate: peak, steadinessPercent: steadiness, ongoing: ongoing))
        }
        // 5. summary, live, series
        let pouringSec = total(out.pours.map { $0.seconds })
        let poured = total(out.pours.map { $0.grams })
        var pauses: [Double] = []
        if out.pours.count > 1 { for q in 1..<out.pours.count { pauses.append((out.pours[q].startAt - out.pours[q - 1].endAt) / 1000) } }
        out.summary = Summary(pours: out.pours.count, pouredGrams: poured, waterInGrams: P[n - 1], pouringSec: pouringSec,
                              meanRate: pouringSec > 0 ? poured / pouringSec : nil, peakRate: out.pours.map { $0.peakRate }.max(),
                              pausesSec: pauses, steps: out.steps.count, durationSec: ts[n - 1], samples: n)
        var l = n - 1
        while l > 0 && ts[l - 1] >= ts[n - 1] - 1 { l -= 1 }
        out.live = Live(at: base + t[n - 1], reading: sm[n - 1].1, waterIn: P[n - 1], rate: lsSlope(ts, P, l, n - 1),
                        pouring: out.pours.last?.ongoing ?? false, settling: absorb[n - 1])
        let strideN = max(1, Int((Double(n) / Double(maxSeriesPoints)).rounded(.up)))
        var k = 0
        while k < n { out.series.append(Point(at: base + t[k], waterIn: P[k], rate: rate[k], reading: g[k])); k += strideN }
        if (n - 1) % strideN != 0 { out.series.append(Point(at: base + t[n - 1], waterIn: P[n - 1], rate: rate[n - 1], reading: g[n - 1])) }
        out.tAbs = t.map { base + $0 }
        out.water = P
        out.ok = true
        return out
    }

    // MARK: against the plan

    public struct PulseRow: Equatable {
        public let index: Int, label: String?, plannedAtSec: Double, plannedToGrams: Double, matched: Bool
        public let actualAtSec: Double?, lateSec: Double?, actualToGrams: Double?, grams: Double?, meanRate: Double?, ongoing: Bool?
    }
    public struct VsPulses { public let zeroAt: Double, baseline: Double, rows: [PulseRow], unmatchedPours: Int }

    public static func vsPulses(_ an: Result, startAt: Double?, pulses: [Pulse]?) -> VsPulses? {
        guard an.ok, let startAt, startAt.isFinite, let pulses, !pulses.isEmpty else { return nil }
        let (w0, w1) = planMatchWindowSec
        let first = an.pours.first { $0.startAt >= startAt + w0 * 1000 }
        let zeroAt = first.map { min($0.startAt, startAt) } ?? startAt
        let baseline = an.pouredAt(zeroAt)
        var from = 0
        var rows: [PulseRow] = []
        for (j, pu) in pulses.enumerated() {
            let planned = startAt + pu.atSec * 1000
            var best = -1, bestD = Double.infinity
            if from < an.pours.count {
                for q in from..<an.pours.count {
                    let d = (an.pours[q].startAt - planned) / 1000
                    if d < w0 || d > w1 { continue }
                    if abs(d) < bestD { bestD = abs(d); best = q }
                }
            }
            if best < 0 {
                rows.append(PulseRow(index: j, label: pu.label, plannedAtSec: pu.atSec, plannedToGrams: pu.toGrams, matched: false,
                                     actualAtSec: nil, lateSec: nil, actualToGrams: nil, grams: nil, meanRate: nil, ongoing: nil))
                continue
            }
            from = best + 1
            let p = an.pours[best]
            rows.append(PulseRow(index: j, label: pu.label, plannedAtSec: pu.atSec, plannedToGrams: pu.toGrams, matched: true,
                                 actualAtSec: (p.startAt - startAt) / 1000, lateSec: (p.startAt - planned) / 1000,
                                 actualToGrams: an.pouredAt(p.endAt) - baseline, grams: p.grams, meanRate: p.meanRate, ongoing: p.ongoing))
        }
        return VsPulses(zeroAt: zeroAt, baseline: baseline, rows: rows, unmatchedPours: an.pours.count - rows.filter { $0.matched }.count)
    }

    public struct StageRow: Equatable {
        public let stageId: String, label: String, kind: String, targetGrams: Double, pours: Int, grams: Double
        public let meanRate: Double?, startAt: Double?, endAt: Double?
    }

    /// Detected pours assigned to brew stages by time.
    public static func byStage(_ an: Result, stages st: [Stage]) -> [StageRow] {
        guard an.ok else { return [] }
        return st.enumerated().map { (i, x) in
            let e = x.events
            let prev = i > 0 ? st[i - 1].events : StageEvents()
            let next = i + 1 < st.count ? st[i + 1].events : StageEvents()
            let fromRaw = e.pourStartAt ?? prev.flowStopAt ?? prev.valveOpenAt ?? -Double.infinity
            let from = fromRaw - 3000
            let to: Double = x.kind == "percolation" ? (e.flowStopAt ?? .infinity)
                : (e.valveOpenAt ?? e.flowStopAt ?? next.pourStartAt.map { $0 - 3000 } ?? .infinity)
            let ps = an.pours.filter { let m = ($0.startAt + $0.endAt) / 2; return m >= from && m <= to }
            let grams = total(ps.map { $0.grams }), secs = total(ps.map { $0.seconds })
            return StageRow(stageId: x.id, label: x.label, kind: x.kind, targetGrams: x.waterTarget, pours: ps.count, grams: grams,
                            meanRate: secs > 0 ? grams / secs : nil, startAt: ps.first?.startAt, endAt: ps.last?.endAt)
        }
    }

    /// Grams in pours that began after `from` (1 s grace) and by `to`.
    public static func stageWater(_ an: Result, from: Double, to: Double) -> Double {
        total(an.pours.filter { $0.startAt >= from - 1000 && $0.startAt <= to }.map { $0.grams })
    }
}
