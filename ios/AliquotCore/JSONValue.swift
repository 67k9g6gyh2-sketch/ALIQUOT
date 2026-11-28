import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

/// A lossless JSON tree. Used for exports, checksums and open-ended fields.
public enum JSONValue: Equatable, Codable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null; return }
        if let b = try? c.decode(Bool.self) { self = .bool(b); return }
        if let d = try? c.decode(Double.self) { self = .number(d); return }
        if let s = try? c.decode(String.self) { self = .string(s); return }
        if let a = try? c.decode([JSONValue].self) { self = .array(a); return }
        if let o = try? c.decode([String: JSONValue].self) { self = .object(o); return }
        throw DecodingError.dataCorruptedError(in: c, debugDescription: "Unsupported JSON value")
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let d): try c.encode(d)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }

    public subscript(key: String) -> JSONValue? {
        if case .object(let o) = self { return o[key] }
        return nil
    }
    public var doubleValue: Double? { if case .number(let d) = self { return d }; return nil }
    public var stringValue: String? { if case .string(let s) = self { return s }; return nil }
    public var arrayValue: [JSONValue]? { if case .array(let a) = self { return a }; return nil }
    public var objectValue: [String: JSONValue]? { if case .object(let o) = self { return o }; return nil }

    public enum ParseError: Error { case unsupported }

    /// Parse with JSONSerialization so booleans and numbers are never confused (CFBoolean check).
    public static func parse(_ data: Data) throws -> JSONValue {
        let obj = try JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
        return try fromFoundation(obj)
    }

    static func fromFoundation(_ o: Any) throws -> JSONValue {
        if o is NSNull { return .null }
        if let s = o as? String { return .string(s) }
        if let n = o as? NSNumber {
            if CFGetTypeID(n) == CFBooleanGetTypeID() { return .bool(n.boolValue) }
            return .number(n.doubleValue)
        }
        if let a = o as? [Any] { return .array(try a.map { try fromFoundation($0) }) }
        if let d = o as? [String: Any] {
            var r: [String: JSONValue] = [:]
            for (k, v) in d { r[k] = try fromFoundation(v) }
            return .object(r)
        }
        throw ParseError.unsupported
    }

    /// Encode any Encodable model into a JSON tree.
    public static func from<T: Encodable>(_ value: T) throws -> JSONValue {
        let data = try JSONEncoder().encode(value)
        return try parse(data)
    }

    /// Decode a model from a JSON tree.
    public func decode<T: Decodable>(_ type: T.Type) throws -> T {
        let data = try JSONEncoder().encode(self)
        return try JSONDecoder().decode(type, from: data)
    }

    /// Null members are equivalent to absent members in the ALIQUOT schema.
    public func strippingNulls() -> JSONValue {
        switch self {
        case .object(let o):
            var r: [String: JSONValue] = [:]
            for (k, v) in o where v != .null { r[k] = v.strippingNulls() }
            return .object(r)
        case .array(let a):
            return .array(a.map { $0.strippingNulls() })
        default:
            return self
        }
    }
}

/// Canonical JSON identical to core.js `canonicalJSON`: keys sorted by UTF-16 code units,
/// no whitespace, numbers formatted like ECMAScript `Number.prototype.toString`.
public enum CanonicalJSON {
    public enum Failure: Error { case nonFiniteNumber }

    public static func string(_ value: JSONValue) throws -> String {
        var out = ""
        try write(value, into: &out)
        return out
    }

    static func write(_ value: JSONValue, into out: inout String) throws {
        switch value {
        case .null: out += "null"
        case .bool(let b): out += b ? "true" : "false"
        case .number(let d): out += try number(d)
        case .string(let s): out += quote(s)
        case .array(let a):
            out += "["
            for (i, x) in a.enumerated() {
                if i > 0 { out += "," }
                try write(x, into: &out)
            }
            out += "]"
        case .object(let o):
            out += "{"
            let keys = o.keys.sorted { Array($0.utf16).lexicographicallyPrecedes(Array($1.utf16)) }
            for (i, k) in keys.enumerated() {
                if i > 0 { out += "," }
                out += quote(k)
                out += ":"
                try write(o[k] ?? .null, into: &out)
            }
            out += "}"
        }
    }

    /// JSON.stringify string escaping.
    public static func quote(_ s: String) -> String {
        var r = "\""
        for u in s.unicodeScalars {
            switch u.value {
            case 0x22: r += "\\\""
            case 0x5C: r += "\\\\"
            case 0x0A: r += "\\n"
            case 0x0D: r += "\\r"
            case 0x09: r += "\\t"
            case 0x08: r += "\\b"
            case 0x0C: r += "\\f"
            default:
                if u.value < 0x20 {
                    let h = String(u.value, radix: 16)
                    r += "\\u" + String(repeating: "0", count: 4 - h.count) + h
                } else {
                    r.unicodeScalars.append(u)
                }
            }
        }
        r += "\""
        return r
    }

    /// Split a decimal/exponent string ("1.25e-07", "15.0") into significant digits and the
    /// ECMAScript exponent n (value = 0.d1d2… × 10^n).
    static func decompose(_ text: String) -> (digits: [Character], n: Int) {
        var desc = text
        var exp = 0
        if let e = desc.firstIndex(where: { $0 == "e" || $0 == "E" }) {
            exp = Int(desc[desc.index(after: e)...]) ?? 0
            desc = String(desc[..<e])
        }
        let parts = desc.split(separator: ".", omittingEmptySubsequences: false)
        let intPart = String(parts[0])
        let fracPart = parts.count > 1 ? String(parts[1]) : ""
        var digits = Array(intPart + fracPart)
        var n = intPart.count + exp
        while digits.count > 1 && digits.first == "0" { digits.removeFirst(); n -= 1 }
        while digits.count > 1 && digits.last == "0" { digits.removeLast() }
        return (digits, n)
    }

    /// ECMAScript Number::toString(10). Shortest round-trip digit count from Swift; among strings of
    /// that length, the one closest to the value (ECMAScript rule) — i.e. the correctly rounded one
    /// when it round-trips. Swift's own printer can pick a different, equally short string.
    public static func number(_ v: Double) throws -> String {
        guard v.isFinite else { throw Failure.nonFiniteNumber }
        if v == 0 { return "0" }
        if v < 0 { return "-" + (try number(-v)) }
        var (digits, n) = decompose("\(v)")
        let rounded = String(format: "%.\(max(0, digits.count - 1))e", v)
        if let back = Double(rounded), back == v {
            let r = decompose(rounded)
            if r.digits.count == digits.count { digits = r.digits; n = r.n }
        }
        let k = digits.count
        let ds = String(digits)
        if k <= n && n <= 21 { return ds + String(repeating: "0", count: n - k) }
        if 0 < n && n <= 21 { return String(digits[0..<n]) + "." + String(digits[n...]) }
        if -6 < n && n <= 0 { return "0." + String(repeating: "0", count: -n) + ds }
        let e = n - 1
        let sign = e < 0 ? "-" : "+"
        if k == 1 { return ds + "e" + sign + String(abs(e)) }
        return String(digits[0]) + "." + String(digits[1...]) + "e" + sign + String(abs(e))
    }

    public static func sha256Hex(_ text: String) -> String {
        #if canImport(CryptoKit)
        let digest = SHA256.hash(data: Data(text.utf8))
        return digest.map { b in
            let h = String(b, radix: 16)
            return h.count == 1 ? "0" + h : h
        }.joined()
        #else
        return ""
        #endif
    }
}
