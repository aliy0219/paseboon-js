import AppKit
import Carbon

struct Config: Decodable {
    let words: [String]
    let spaces, punctuation, repeats, layout, finglish, typo: Bool
}

func normalized(_ text: String) -> [Unicode.Scalar] {
    text.precomposedStringWithCompatibilityMapping.lowercased().unicodeScalars.compactMap {
        switch $0 {
        case "ي", "ى": return "ی"
        case "ك": return "ک"
        case "ـ", "\u{200c}", "\u{200d}", "\u{064b}"..."\u{065f}", "\u{0670}": return nil
        default: return $0
        }
    }
}

let keys = Dictionary(uniqueKeysWithValues: zip("ضصثقفغعهخحجچشسیبلاتنمکگظطزرذدپو", "qwertyuiop[]asdfghjkl;'zxcvbnm,").map { ($0, String($1)) })
let latin = Dictionary(uniqueKeysWithValues: zip("آابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهی",
    "aa a b p t s j ch h kh d z r z zh s sh s z t z a gh f gh k g l m n v h i".split(separator: " ").map(String.init)))

func translate(_ word: String, _ map: [Character:String]) -> String {
    word.map { map[$0] ?? String($0) }.joined()
}

// Store only positions in configured patterns, never a buffer of typed text.
struct Position: Hashable {
    let index: Int
    let edited: Bool
}
struct Pattern {
    let letters: [Unicode.Scalar]
    // Some Persian letters occupy punctuation keys on a US keyboard.
    let literalPunctuation: Set<Unicode.Scalar>
    var active = Set<Position>()

    mutating func advance(_ c: Unicode.Scalar, config: Config) -> Bool {
        var next = Set<Position>()
        if c == letters[0] { next.insert(Position(index: 1, edited: false)) }
        for state in active {
            let i = state.index
            if letters[i] == c { next.insert(Position(index: i+1, edited: state.edited)) }
            if config.repeats && letters[i-1] == c { next.insert(state) }
            // Keep both ends exact to avoid locking before the last character.
            if config.typo && letters.count >= 5 && !state.edited {
                next.insert(Position(index: i, edited: true))
                if i+1 < letters.count {
                    next.insert(Position(index: i+1, edited: true))
                    if letters[i+1] == c { next.insert(Position(index: i+2, edited: true)) }
                }
            }
        }
        active = next
        return next.contains { $0.index == letters.count }
    }
}

struct Matcher {
    let config: Config
    var patterns: [Pattern] = []
    // A snapshot stores only pattern positions. Ignored separators also take
    // one undo step so deleting a space never removes the preceding letter.
    private var undo: [[Set<Position>]] = []
    private let undoLimit = 64
    init(_ cfg: Config) {
        config = cfg
        var variants = Set<String>()
        for word in cfg.words {
            let base = String(String.UnicodeScalarView(normalized(word).filter { !ignored($0) }))
            variants.insert(base)
            if cfg.layout {
                variants.insert(translate(base, keys))
                variants.insert(translate(base, Dictionary(uniqueKeysWithValues: keys.map { (Character($1), String($0)) })))
            }
            if cfg.finglish && base.contains(where: { latin[$0] != nil }) {
                let roman = translate(base, latin)
                variants.insert(roman)
                if let first = roman.firstIndex(of: "i") {
                    variants.insert(roman.replacingCharacters(in: first...first, with: "ee"))
                }
                variants.insert(roman.replacingOccurrences(of: "i", with: "ee"))
            }
        }
        for word in variants {
            let letters = normalized(word)
            let literal = Set(letters.filter { CharacterSet.punctuationCharacters.contains($0) })
            if !letters.isEmpty { patterns.append(Pattern(letters: letters, literalPunctuation: literal)) }
        }
    }
    func ignored(_ c: Unicode.Scalar) -> Bool {
        (config.spaces && CharacterSet.whitespaces.contains(c)) ||
        (config.punctuation && CharacterSet.punctuationCharacters.contains(c))
    }
    mutating func reset() {
        undo.removeAll(keepingCapacity: true)
        for i in patterns.indices { patterns[i].active.removeAll() }
    }
    mutating func key(_ text: String, backspace: Bool, modified: Bool = false) -> Bool {
        if backspace {
            guard !modified, let previous = undo.popLast() else {
                reset()
                return false
            }
            for i in patterns.indices { patterns[i].active = previous[i] }
            return false
        }
        guard !text.isEmpty, !text.unicodeScalars.contains(where: {
            $0.value < 32 || $0.value == 127 || (0xf700...0xf8ff).contains($0.value)
        }) else { reset(); return false }

        for character in text {
            if undo.count == undoLimit { undo.removeFirst() }
            undo.append(patterns.map(\.active))
            if advance(String(character)) { return true }
        }
        return false
    }

    private mutating func advance(_ text: String) -> Bool {
        for c in normalized(text) {
            let skip = ignored(c)
            for i in patterns.indices {
                if skip && !patterns[i].literalPunctuation.contains(c) { continue }
                if patterns[i].advance(c, config: config) {
                    reset()
                    return true
                }
            }
        }
        return false
    }
}

func send(_ message: String) {
    print(message)
    fflush(stdout)
}
guard let line = readLine(), let config = try? JSONDecoder().decode(Config.self, from: Data(line.utf8)) else { exit(2) }
var matcher = Matcher(config)
if CommandLine.arguments.contains("--test") {
    while let sample = readLine() {
        matcher.reset()
        let matched = sample.unicodeScalars.contains { character in
            matcher.key(String(character), backspace: character == "\u{8}" || character == "\u{7f}")
        }
        send(matched ? "match" : "none")
    }
    exit(0)
}
guard CGPreflightListenEventAccess() || CGRequestListenEventAccess() else { exit(3) }
let parent = getppid()
var lastTime: UInt64 = 0
var lastApp: pid_t = -1
let mask = [CGEventType.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown]
    .reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
var tap: CFMachPort?
tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .tailAppendEventTap, options: .listenOnly,
    eventsOfInterest: mask, callback: { _, type, event, _ in
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            matcher.reset()
            if let port = tap { CGEvent.tapEnable(tap: port, enable: true) }
            return nil
        }
        let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier
        guard type == .keyDown, let app = pid, app != parent, !IsSecureEventInputEnabled(),
              event.flags.intersection([.maskCommand, .maskControl]).isEmpty
        else { matcher.reset(); return nil }
        if app != lastApp || event.timestamp &- lastTime > 5_000_000_000 { matcher.reset() }
        lastTime = event.timestamp
        lastApp = app
        let backspace = event.getIntegerValueField(.keyboardEventKeycode) == Int64(kVK_Delete)
        let modified = !event.flags.intersection([.maskAlternate, .maskSecondaryFn, .maskShift]).isEmpty
        let text = backspace ? "" : (NSEvent(cgEvent: event)?.characters ?? "")
        if matcher.key(text, backspace: backspace, modified: modified) { send("match") }
        return nil
    }, userInfo: nil)
guard let port = tap else { exit(4) }
CFRunLoopAddSource(CFRunLoopGetMain(), CFMachPortCreateRunLoopSource(nil, port, 0), .commonModes)
Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
    if getppid() != parent { exit(0) }
}
send("ready")
CFRunLoopRun()
