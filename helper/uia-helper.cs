// uia-helper: the only part that touches Windows.
// Reads the browser through UI Automation and acts with real mouse/keyboard input.
// Speaks one JSON object per line on stdin/stdout. No network port is opened.
// C# 5 on purpose, so the compiler built into Windows can build it.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace UiaHelper
{
    // ---------------- UI Automation COM interfaces ----------------
    // Method ORDER is the binary contract. "_unused" entries only hold their slot.
    // The order was checked against Microsoft's uiautomationclient.h layout.

    [ComImport, Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomation
    {
        [return: MarshalAs(UnmanagedType.Bool)]
        bool CompareElements(IUIAutomationElement a, IUIAutomationElement b);
        void CompareRuntimeIds_unused();
        void GetRootElement_unused();
        IUIAutomationElement ElementFromHandle(IntPtr hwnd);
        IUIAutomationElement ElementFromPoint(POINT pt);
        IUIAutomationElement GetFocusedElement();
        void GetRootElementBuildCache_unused();
        void ElementFromHandleBuildCache_unused();
        void ElementFromPointBuildCache_unused();
        void GetFocusedElementBuildCache_unused();
        void CreateTreeWalker_unused();
        IUIAutomationTreeWalker get_ControlViewWalker();
        void get_ContentViewWalker_unused();
        void get_RawViewWalker_unused();
        void get_RawViewCondition_unused();
        IUIAutomationCondition get_ControlViewCondition();
        void get_ContentViewCondition_unused();
        IUIAutomationCacheRequest CreateCacheRequest();
        void CreateTrueCondition_unused();
        void CreateFalseCondition_unused();
        IUIAutomationCondition CreatePropertyCondition(int propertyId, object value);
    }

    [ComImport, Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomationElement
    {
        void SetFocus();
        [return: MarshalAs(UnmanagedType.SafeArray, SafeArraySubType = VarEnum.VT_I4)]
        int[] GetRuntimeId();
        IUIAutomationElement FindFirst(int scope, IUIAutomationCondition condition);
        IUIAutomationElementArray FindAll(int scope, IUIAutomationCondition condition);
        void FindFirstBuildCache_unused();
        void FindAllBuildCache_unused();
        IUIAutomationElement BuildUpdatedCache(IUIAutomationCacheRequest request);
        object GetCurrentPropertyValue(int propertyId);
        void GetCurrentPropertyValueEx_unused();
        object GetCachedPropertyValue(int propertyId);
        void GetCachedPropertyValueEx_unused();
        void GetCurrentPatternAs_unused();
        void GetCachedPatternAs_unused();
        [return: MarshalAs(UnmanagedType.IUnknown)]
        object GetCurrentPattern(int patternId);
        void GetCachedPattern_unused();
        void GetCachedParent_unused();
        IUIAutomationElementArray GetCachedChildren();
    }

    [ComImport, Guid("14314595-b4bc-4055-95f2-58f2e42c9855"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomationElementArray
    {
        int get_Length();
        IUIAutomationElement GetElement(int index);
    }

    [ComImport, Guid("352ffba8-0973-437c-a61f-f64cafd81df9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomationCondition { }

    [ComImport, Guid("b32a92b5-bc25-4078-9c08-d7ee95c48e03"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomationCacheRequest
    {
        void AddProperty(int propertyId);
        void AddPattern_unused();
        void Clone_unused();
        void get_TreeScope_unused();
        void put_TreeScope(int scope);
        void get_TreeFilter_unused();
        void put_TreeFilter(IUIAutomationCondition filter);
        void get_AutomationElementMode_unused();
        void put_AutomationElementMode(int mode);
    }

    [ComImport, Guid("4042c624-389c-4afc-a630-9df854a541fc"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomationTreeWalker
    {
        IUIAutomationElement GetParentElement(IUIAutomationElement element);
    }

    [ComImport, Guid("fb377fbe-8ea6-46d5-9c73-6499642d3059"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomationInvokePattern { void Invoke(); }

    [ComImport, Guid("a94cd8b1-0844-4cd6-9d2d-640537ab39e9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomationValuePattern
    {
        void SetValue([MarshalAs(UnmanagedType.BStr)] string value);
        [return: MarshalAs(UnmanagedType.BStr)]
        string get_CurrentValue();
    }

    [ComImport, Guid("94cf8058-9b8d-4ab9-8bfd-4cd0a33c8c70"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomationTogglePattern
    {
        void Toggle();
        int get_CurrentToggleState();
    }

    [ComImport, Guid("a8efa66a-0fda-421a-9194-38021f3578ea"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomationSelectionItemPattern { void Select(); }

    [ComImport, Guid("619be086-1f4e-4ee4-bafa-210128738730"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomationExpandCollapsePattern
    {
        void Expand();
        void Collapse();
    }

    [ComImport, Guid("b488300f-d015-4f19-9c29-bb595e3645ef"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IUIAutomationScrollItemPattern { void ScrollIntoView(); }

    // ---------------- Win32 ----------------
    [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L; public int T; public int R; public int B; }
    [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public POINT pt; }
    [StructLayout(LayoutKind.Sequential)]
    struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)]
    struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)]
    struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
    [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }

    static class Win
    {
        public delegate bool EnumProc(IntPtr h, IntPtr l);
        public delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint tid, uint time);
        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] public static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
        [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h, int id);
        [DllImport("user32.dll")] public static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr hmod, WinEventProc cb, uint pid, uint tid, uint flags);
        [DllImport("user32.dll")] public static extern bool UnhookWinEvent(IntPtr hook);
        [DllImport("user32.dll")] public static extern int GetMessage(out MSG msg, IntPtr h, uint min, uint max);
        [DllImport("user32.dll")] public static extern bool PeekMessage(out MSG msg, IntPtr h, uint min, uint max, uint remove);
        [DllImport("user32.dll")] public static extern bool PostThreadMessage(uint tid, uint msg, IntPtr w, IntPtr l);
        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
        [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr l);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int max);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
        [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
        [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScanEx(char c, IntPtr layout);
        [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
        [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint thread);
        [DllImport("user32.dll")] public static extern short GetKeyState(int vk);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int MessageBox(IntPtr h, string text, string caption, uint type);
    }

    // UI Automation ids (from uiautomationclient.h)
    static class P
    {
        public const int RuntimeId = 30000, Rect = 30001, ControlType = 30003, Name = 30005, Focused = 30008,
            Focusable = 30009, Enabled = 30010, AutomationId = 30011, ClassName = 30012, Password = 30019,
            Offscreen = 30022, Value = 30045, ExpandState = 30070, Selected = 30079, ToggleState = 30086,
            AriaRole = 30101, Landmark = 30157, Heading = 30173, ExpandAvailable = 30028;
        public const int Invoke = 10000, ValuePattern = 10002, ExpandCollapse = 10005, SelectionItem = 10010,
            Toggle = 10015, ScrollItem = 10017;
        public const int Document = 50030, Edit = 50004, TabItem = 50019, Window = 50032, ListItem = 50007;
        public const int Children = 2, Descendants = 4;
        public const int ScrollAvailable = 30034, ScrollPercent = 30055;
    }

    class Entry { public IUIAutomationElement El; public string Key; public bool Chrome; }
    class RawJson { public string Text; }

    class Helper
    {
        const int MaxNodes = 6000;
        const uint WM_QUIT = 0x0012, WM_HOTKEY = 0x0312, WM_HOOK_PID = 0x8001;
        const uint MOD_ALT = 0x1, MOD_CONTROL = 0x2, MOD_SHIFT = 0x4, MOD_NOREPEAT = 0x4000;
        const uint VK_PAUSE = 0x13, VK_ESCAPE = 0x1B;
        const uint WINEVENT_OUTOFCONTEXT = 0, WINEVENT_SKIPOWNPROCESS = 2;

        IUIAutomation uia;
        IUIAutomationTreeWalker walker;
        IUIAutomationCacheRequest deepCache, shallowCache;
        IUIAutomationCondition controlView;
        IntPtr hwnd = IntPtr.Zero;
        IUIAutomationElement cachedDoc;
        IntPtr cachedDocHwnd = IntPtr.Zero;
        long cachedDocTick;
        uint browserPid;
        readonly Dictionary<int, Entry> byId = new Dictionary<int, Entry>();
        readonly Dictionary<string, int> idByKey = new Dictionary<string, int>();
        int nextId = (int)(DateTime.UtcNow.Ticks % 1000000) + 1;
        volatile bool halted;
        bool mine;
        List<object> lastTabs;
        string lastAddress = "";
        int typeDelay = 0;

        // background Win32 thread: global panic hotkey + browser change event hook
        Thread watchThread;
        uint watchTid;
        ManualResetEvent watchReady;
        Win.WinEventProc winEventCb;
        IntPtr winEventHook = IntPtr.Zero;
        long changeSeq;
        long lastChangeTick = Stopwatch.GetTimestamp();
        volatile bool hasEvents;

        void EnsureWatcher()
        {
            if (watchThread != null) return;
            watchReady = new ManualResetEvent(false);
            winEventCb = new Win.WinEventProc(OnWinEvent);
            watchThread = new Thread(WatchLoop);
            watchThread.IsBackground = true;
            watchThread.Start();
            watchReady.WaitOne(1000);
        }

        void OnWinEvent(IntPtr hook, uint ev, IntPtr h, int idObject, int idChild, uint tid, uint time)
        {
            // Keep callback lock-free and tiny: never call UIA/COM from inside a WinEvent callback.
            // Skip LOCATIONCHANGE (0x800B) and cursor/chrome-part noise so hover animations don't stall settling.
            if (ev == 0x800B) return;
            if (idObject < 0 && idObject != -4) return;
            hasEvents = true;
            Interlocked.Increment(ref changeSeq);
            Interlocked.Exchange(ref lastChangeTick, Stopwatch.GetTimestamp());
        }

        void WatchLoop()
        {
            watchTid = Win.GetCurrentThreadId();
            bool hk1 = Win.RegisterHotKey(IntPtr.Zero, 1, MOD_CONTROL | MOD_ALT | MOD_SHIFT | MOD_NOREPEAT, VK_ESCAPE);
            bool hk2 = Win.RegisterHotKey(IntPtr.Zero, 2, MOD_CONTROL | MOD_ALT | MOD_NOREPEAT, VK_PAUSE);
            MSG msg;
            // Force message queue creation before signaling ready (even if both RegisterHotKey calls failed).
            Win.PeekMessage(out msg, IntPtr.Zero, 0, 0, 0);
            watchReady.Set();
            try
            {
                while (Win.GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
                {
                    if (msg.message == WM_HOTKEY)
                    {
                        halted = true;
                    }
                    else if (msg.message == WM_HOOK_PID)
                    {
                        if (winEventHook != IntPtr.Zero) { Win.UnhookWinEvent(winEventHook); winEventHook = IntPtr.Zero; }
                        uint pid = (uint)msg.wParam.ToInt64();
                        if (pid != 0)
                        {
                            winEventHook = Win.SetWinEventHook(0x8000, 0x800E, IntPtr.Zero, winEventCb, pid, 0,
                                WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS);
                            hasEvents = winEventHook != IntPtr.Zero;
                            Interlocked.Increment(ref changeSeq);
                            Interlocked.Exchange(ref lastChangeTick, Stopwatch.GetTimestamp());
                        }
                    }
                }
            }
            finally
            {
                if (winEventHook != IntPtr.Zero) { Win.UnhookWinEvent(winEventHook); winEventHook = IntPtr.Zero; }
                if (hk1) Win.UnregisterHotKey(IntPtr.Zero, 1);
                if (hk2) Win.UnregisterHotKey(IntPtr.Zero, 2);
            }
        }

        public void Dispose()
        {
            if (watchTid != 0) Win.PostThreadMessage(watchTid, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
        }

        void HookPid(uint pid)
        {
            EnsureWatcher();
            if (watchTid != 0) Win.PostThreadMessage(watchTid, WM_HOOK_PID, new IntPtr((long)pid), IntPtr.Zero);
        }

        static double ElapsedMs(long fromTick)
        {
            return (Stopwatch.GetTimestamp() - fromTick) * 1000.0 / Stopwatch.Frequency;
        }

        void InvalidateDoc() { cachedDoc = null; cachedDocHwnd = IntPtr.Zero; cachedDocTick = 0; }

        // ---------- setup ----------
        void Init()
        {
            if (uia != null) return;
            Type t = Type.GetTypeFromCLSID(new Guid("e22ad333-b25f-460c-83d0-0581107395c9")); // CUIAutomation8
            object o;
            try { o = Activator.CreateInstance(t); }
            catch { o = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("ff48dba4-60ef-4201-aa87-54103eef594e"))); }
            uia = (IUIAutomation)o;
            walker = uia.get_ControlViewWalker();
            controlView = uia.get_ControlViewCondition();
            deepCache = MakeCache(7);    // element + all descendants in ONE cross-process call
            shallowCache = MakeCache(3); // element + children
        }

        IUIAutomationCacheRequest MakeCache(int scope)
        {
            IUIAutomationCacheRequest c = uia.CreateCacheRequest();
            int[] props = { P.RuntimeId, P.Rect, P.ControlType, P.Name, P.Focused, P.Focusable, P.Enabled, P.ClassName,
                P.Password, P.Offscreen, P.Value, P.Selected, P.ToggleState, P.AriaRole, P.Landmark, P.Heading, P.ExpandAvailable };
            foreach (int p in props) c.AddProperty(p);
            c.put_TreeScope(scope);
            c.put_TreeFilter(controlView);
            c.put_AutomationElementMode(1); // full: we can act on these elements later
            return c;
        }

        // ---------- small property helpers ----------
        static object Cur(IUIAutomationElement e, int p) { return e.GetCurrentPropertyValue(p); }
        static string Str(object o, int max)
        {
            string s = o as string;
            if (s == null) return "";
            return s.Length > max ? s.Substring(0, max) : s;
        }
        static int Int(object o) { return o is int ? (int)o : 0; }
        static bool Bool(object o) { return o is bool && (bool)o; }
        static Rectangle Rct(object o)
        {
            double[] d = o as double[];
            if (d == null || d.Length < 4) return Rectangle.Empty;
            foreach (double v in d) if (double.IsNaN(v) || double.IsInfinity(v) || Math.Abs(v) > 1000000) return Rectangle.Empty;
            return new Rectangle((int)Math.Round(d[0]), (int)Math.Round(d[1]), (int)Math.Round(d[2]), (int)Math.Round(d[3]));
        }
        static string NameOf(IUIAutomationElement e) { return Str(Cur(e, P.Name), 300); }

        // ---------- windows ----------
        static string ClassOf(IntPtr h) { StringBuilder s = new StringBuilder(128); Win.GetClassName(h, s, 128); return s.ToString(); }
        static string TitleOf(IntPtr h) { StringBuilder s = new StringBuilder(512); Win.GetWindowText(h, s, 512); return s.ToString(); }
        static uint PidOf(IntPtr h) { uint p; Win.GetWindowThreadProcessId(h, out p); return p; }

        // Does this window belong to the attached browser (or to a dialog it owns)?
        bool Belongs(IntPtr h)
        {
            if (h == IntPtr.Zero) return false;
            // only the attached window and popups it owns, not other browser windows
            return Win.GetAncestor(h, 2) == hwnd || Win.GetAncestor(h, 3) == hwnd;
        }

        static List<string> SplitCommandLine(string cl)
        {
            List<string> args = new List<string>();
            if (string.IsNullOrEmpty(cl)) return args;
            StringBuilder cur = new StringBuilder();
            bool inQuote = false;
            for (int i = 0; i < cl.Length; i++)
            {
                char ch = cl[i];
                if (ch == '"') { inQuote = !inQuote; continue; }
                if (!inQuote && char.IsWhiteSpace(ch))
                {
                    if (cur.Length > 0) { args.Add(cur.ToString()); cur.Length = 0; }
                    continue;
                }
                cur.Append(ch);
            }
            if (cur.Length > 0) args.Add(cur.ToString());
            return args;
        }

        static bool HasProfileArg(string cl, string profileDir)
        {
            const string prefix = "--user-data-dir=";
            foreach (string arg in SplitCommandLine(cl))
            {
                if (arg.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                {
                    string val = arg.Substring(prefix.Length).TrimEnd('\\');
                    if (string.Equals(val, profileDir, StringComparison.OrdinalIgnoreCase)) return true;
                }
            }
            return false;
        }

        static HashSet<uint> ProfilePids(string exe, string profileDir)
        {
            HashSet<uint> set = new HashSet<uint>();
            using (ManagementObjectSearcher s = new ManagementObjectSearcher(
                "SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = '" + exe + "'"))
            {
                foreach (ManagementBaseObject m in s.Get())
                {
                    string cl = m["CommandLine"] as string;
                    if (cl == null || cl.Contains("--type=")) continue;
                    if (!HasProfileArg(cl, profileDir)) continue;
                    set.Add(Convert.ToUInt32(m["ProcessId"]));
                }
            }
            return set;
        }

        object Attach(Dictionary<string, object> a)
        {
            Init();
            EnsureWatcher();
            string exe = (string)a["exe"];
            if (exe != "msedge.exe" && exe != "chrome.exe") throw new Exception("unsupported browser " + exe);
            string profile = ((string)a["profileDir"]).TrimEnd('\\');
            mine = Bool(a["mine"]);
            if (a.ContainsKey("typeDelay")) typeDelay = Math.Max(0, Math.Min(200, Convert.ToInt32(a["typeDelay"])));
            HashSet<uint> own = ProfilePids(exe, profile);
            HashSet<uint> all = new HashSet<uint>();
            foreach (System.Diagnostics.Process pr in System.Diagnostics.Process.GetProcessesByName(exe.Replace(".exe", "")))
                all.Add((uint)pr.Id);

            IntPtr found = IntPtr.Zero;
            Win.EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (!Win.IsWindowVisible(h) || ClassOf(h) != "Chrome_WidgetWin_1") return true;
                if (Win.GetWindow(h, 4) != IntPtr.Zero || TitleOf(h).Length == 0) return true;
                uint pid = PidOf(h);
                bool ok = mine ? (all.Contains(pid) && !own.Contains(pid)) : own.Contains(pid);
                if (!ok) return true;
                RECT r; Win.GetWindowRect(h, out r);
                if (!Win.IsIconic(h) && (r.R - r.L < 300 || r.B - r.T < 200)) return true;
                found = h; return false; // EnumWindows goes front to back, so this is the latest used one
            }, IntPtr.Zero);

            Dictionary<string, object> res = new Dictionary<string, object>();
            res["found"] = found != IntPtr.Zero;
            if (found != IntPtr.Zero)
            {
                uint pid = PidOf(found);
                bool pidChanged = pid != browserPid;
                hwnd = found;
                browserPid = pid;
                lastTabs = null;
                InvalidateDoc();
                if (pidChanged) HookPid(pid);
            }
            return res;
        }

        void NeedWindow()
        {
            Init();
            if (hwnd == IntPtr.Zero || !Win.IsWindow(hwnd)) throw new Exception("NO_WINDOW: the browser window is gone");
        }

        // ---------- safety ----------
        void CheckStop()
        {
            POINT c;
            if (Win.GetCursorPos(out c) && c.X <= 1 && c.Y <= 1) halted = true;
            if (halted) throw new Exception("KILL_SWITCH: stop triggered (corner or Ctrl+Alt+Shift+Esc / Ctrl+Alt+Pause). Restart the server to resume.");
        }

        void Foreground()
        {
            CheckStop();
            NeedWindow();
            if (Win.IsIconic(hwnd)) { Win.ShowWindow(hwnd, 9); Thread.Sleep(150); }
            IntPtr fg = Win.GetForegroundWindow();
            if (Belongs(fg)) return;
            uint ignore;
            uint other = Win.GetWindowThreadProcessId(fg, out ignore), me = Win.GetCurrentThreadId();
            Win.AttachThreadInput(me, other, true);
            Win.BringWindowToTop(hwnd);
            Win.SetForegroundWindow(hwnd);
            Win.AttachThreadInput(me, other, false);
            for (int i = 0; i < 20; i++) { if (Belongs(Win.GetForegroundWindow())) return; Thread.Sleep(25); }
            throw new Exception("could not bring the browser to the front. Click the browser window once and retry.");
        }

        // Called before every keystroke: never type into another program.
        void GuardTyping()
        {
            CheckStop();
            IntPtr fg = Win.GetForegroundWindow();
            if (!Belongs(fg)) throw new Exception("stopped: the browser lost focus while typing");
            // typing a path here would get around UPLOAD_DIR
            if (ClassOf(fg) == "#32770") throw new Exception("a file dialog is open: use browser_upload or click Cancel");
        }

        // ---------- input ----------
        static void Send(params INPUT[] inputs)
        {
            uint n = Win.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
            if (n != inputs.Length) throw new Exception("Windows rejected the input (is the browser running as administrator?)");
        }
        static INPUT Mouse(uint flags, int dx, int dy, uint data)
        {
            INPUT i = new INPUT(); i.type = 0;
            i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.dwFlags = flags; i.u.mi.mouseData = data;
            return i;
        }
        static INPUT Key(ushort vk, ushort scan, uint flags)
        {
            INPUT i = new INPUT(); i.type = 1;
            i.u.ki.wVk = vk; i.u.ki.wScan = scan; i.u.ki.dwFlags = flags;
            return i;
        }
        static bool Extended(int vk) { return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E; }
        static void KeyDown(int vk) { Send(Key((ushort)vk, (ushort)Win.MapVirtualKey((uint)vk, 0), Extended(vk) ? 1u : 0u)); }
        static void KeyUp(int vk) { Send(Key((ushort)vk, (ushort)Win.MapVirtualKey((uint)vk, 0), (Extended(vk) ? 1u : 0u) | 2u)); }
        static void Chord(int[] mods, int vk)
        {
            List<int> down = new List<int>();
            try
            {
                foreach (int m in mods) { KeyDown(m); down.Add(m); }
                KeyDown(vk); KeyUp(vk);
            }
            finally { for (int i = down.Count - 1; i >= 0; i--) KeyUp(down[i]); } // never leave Ctrl stuck
        }

        static void AppendCharInputs(List<INPUT> list, char ch, IntPtr layout, bool caps)
        {
            short scan = Win.VkKeyScanEx(ch, layout);
            int vk = scan & 0xFF, mods = (scan >> 8) & 0xFF;
            if (scan != -1 && (mods == 0 || mods == 1) && !caps)
            {
                ushort m = (ushort)Win.MapVirtualKey((uint)vk, 0);
                uint ext = Extended(vk) ? 1u : 0u;
                if (mods == 1) list.Add(Key(0x10, (ushort)Win.MapVirtualKey(0x10, 0), 0));
                list.Add(Key((ushort)vk, m, ext));
                list.Add(Key((ushort)vk, m, ext | 2u));
                if (mods == 1) list.Add(Key(0x10, (ushort)Win.MapVirtualKey(0x10, 0), 2u));
            }
            else
            {
                list.Add(Key(0, ch, 4));
                list.Add(Key(0, ch, 6));
            }
        }

        void TypeText(string text, bool secretBurst)
        {
            uint ignore;
            IntPtr layout = Win.GetKeyboardLayout(Win.GetWindowThreadProcessId(Win.GetForegroundWindow(), out ignore));
            bool caps = (Win.GetKeyState(0x14) & 1) != 0;
            // Secrets: single burst after verifying password box once (faster AND no 4ms gap for focus-stealing JS).
            // Normal text with default TYPE_DELAY_MS=0: fast 24-char chunks (1 GuardTyping check per chunk).
            if (secretBurst || typeDelay <= 0)
            {
                int chunkSize = secretBurst ? 256 : 24;
                List<INPUT> batch = new List<INPUT>(Math.Min(text.Length, chunkSize) * 4);
                int chars = 0;
                for (int i = 0; i < text.Length; i++)
                {
                    char ch = text[i];
                    if (ch == '\r') continue;
                    if (ch == '\n')
                    {
                        batch.Add(Key(0x10, (ushort)Win.MapVirtualKey(0x10, 0), 0));
                        batch.Add(Key(0x0D, (ushort)Win.MapVirtualKey(0x0D, 0), 0));
                        batch.Add(Key(0x0D, (ushort)Win.MapVirtualKey(0x0D, 0), 2u));
                        batch.Add(Key(0x10, (ushort)Win.MapVirtualKey(0x10, 0), 2u));
                    }
                    else if (ch == '\t') AppendCharInputs(batch, ' ', layout, caps);
                    else if (char.IsControl(ch)) continue;
                    else AppendCharInputs(batch, ch, layout, caps);
                    chars++;
                    if (chars >= chunkSize)
                    {
                        GuardTyping();
                        Send(batch.ToArray());
                        batch.Clear();
                        chars = 0;
                    }
                }
                if (batch.Count > 0)
                {
                    GuardTyping();
                    Send(batch.ToArray());
                }
                return;
            }
            // Explicit TYPE_DELAY_MS > 0 fallback for picky fields that drop fast keystrokes.
            foreach (char ch in text)
            {
                GuardTyping();
                if (ch == '\r') continue;
                if (ch == '\n') { Chord(new int[] { 0x10 }, 0x0D); continue; } // Shift+Enter: new line, not "send"
                if (ch == '\t') { TypeChar(' ', layout, caps); continue; }     // Tab would jump to another field
                if (char.IsControl(ch)) continue;
                TypeChar(ch, layout, caps);
                Thread.Sleep(typeDelay);
            }
        }

        void TypeChar(char ch, IntPtr layout, bool caps)
        {
            short scan = Win.VkKeyScanEx(ch, layout);
            int vk = scan & 0xFF, mods = (scan >> 8) & 0xFF;
            if (scan != -1 && (mods == 0 || mods == 1) && !caps)
            {
                Chord(mods == 1 ? new int[] { 0x10 } : new int[0], vk); // real key codes, like a keyboard
            }
            else
            {
                Send(Key(0, ch, 4), Key(0, ch, 6)); // any other character, sent as Unicode
            }
        }

        void MoveTo(Point p)
        {
            CheckStop();
            int vx = Win.GetSystemMetrics(76), vy = Win.GetSystemMetrics(77);
            int vw = Math.Max(2, Win.GetSystemMetrics(78)), vh = Math.Max(2, Win.GetSystemMetrics(79));
            int nx = (int)(((long)(p.X - vx) * 65535) / (vw - 1));
            int ny = (int)(((long)(p.Y - vy) * 65535) / (vh - 1));
            Send(Mouse(0x8001 | 0x4000, nx, ny, 0)); // a real move event
            Win.SetCursorPos(p.X, p.Y);              // then pin the exact pixel
            Thread.Sleep(8);
        }

        static void ButtonFlags(string button, out uint down, out uint up)
        {
            if (button == "right") { down = 0x8; up = 0x10; }
            else if (button == "middle") { down = 0x20; up = 0x40; }
            else { down = 0x2; up = 0x4; }
        }

        void ClickPoint(Point p, string button, int count, int holdMs)
        {
            MoveTo(p);
            POINT c; Win.GetCursorPos(out c);
            if (Math.Abs(c.X - p.X) > 2 || Math.Abs(c.Y - p.Y) > 2) throw new Exception("stopped: the mouse was moved by someone else");
            if (!Belongs(Win.WindowFromPoint(c))) throw new Exception("click blocked: another program's window is on top of that spot");
            uint down, up; ButtonFlags(button, out down, out up);
            for (int i = 0; i < count; i++)
            {
                Send(Mouse(down, 0, 0, 0));
                try { Thread.Sleep(holdMs > 0 ? holdMs : 12); }
                finally { Send(Mouse(up, 0, 0, 0)); }
                if (i < count - 1) Thread.Sleep(40);
            }
        }

        // ---------- elements ----------
        int Register(IUIAutomationElement e, string key, bool chrome)
        {
            int id;
            if (key.Length == 0 || !idByKey.TryGetValue(key, out id))
            {
                id = nextId++;
                if (key.Length > 0) idByKey[key] = id;
            }
            Entry en = new Entry(); en.El = e; en.Key = key; en.Chrome = chrome;
            byId[id] = en;
            return id;
        }

        Entry Get(Dictionary<string, object> a, string idKey, string expectKey)
        {
            NeedWindow();
            Entry e;
            if (!a.ContainsKey(idKey) || !byId.TryGetValue(Convert.ToInt32(a[idKey]), out e))
                throw new Exception("STALE: element is unknown, take a new snapshot");
            if (expectKey != null && a.ContainsKey(expectKey))
            {
                string now = NameOf(e.El), seen = (string)a[expectKey];
                if (now != seen) throw new Exception("STALE: element now reads \"" + Str(now, 60) + "\", take a new snapshot");
            }
            return e;
        }

        IUIAutomationElement Document()
        {
            NeedWindow();
            if (cachedDoc != null && cachedDocHwnd == hwnd && ElapsedMs(cachedDocTick) < 2000)
            {
                try
                {
                    if (Int(Cur(cachedDoc, P.ControlType)) == P.Document) return cachedDoc;
                }
                catch (COMException) { }
                InvalidateDoc();
            }
            IUIAutomationElement win = uia.ElementFromHandle(hwnd);
            IUIAutomationCondition isDoc = uia.CreatePropertyCondition(P.ControlType, P.Document);
            IUIAutomationElement first = win.FindFirst(P.Descendants, isDoc);
            if (first == null) return null;
            RECT wr; Win.GetWindowRect(hwnd, out wr);
            Rectangle r = Rct(Cur(first, P.Rect));
            long winArea = (long)(wr.R - wr.L) * (wr.B - wr.T);
            IUIAutomationElement chosen = first;
            if ((long)r.Width * r.Height * 10 < winArea * 3)
            {
                // small first document (side panel?) -> take the biggest one instead
                IUIAutomationElementArray all = win.FindAll(P.Descendants, isDoc);
                long bestArea = (long)r.Width * r.Height;
                for (int i = 0; all != null && i < all.get_Length(); i++)
                {
                    IUIAutomationElement d = all.GetElement(i);
                    Rectangle dr = Rct(Cur(d, P.Rect));
                    if ((long)dr.Width * dr.Height > bestArea) { chosen = d; bestArea = (long)dr.Width * dr.Height; }
                }
            }
            cachedDoc = chosen;
            cachedDocHwnd = hwnd;
            cachedDocTick = Stopwatch.GetTimestamp();
            return chosen;
        }

        Rectangle PageRect()
        {
            IUIAutomationElement d = Document();
            if (d == null) throw new Exception("no web page found in the browser window");
            return Rct(Cur(d, P.Rect));
        }

        bool IsWithin(IUIAutomationElement child, IUIAutomationElement parent)
        {
            IUIAutomationElement cur = child;
            for (int i = 0; cur != null && i < 60; i++)
            {
                if (uia.CompareElements(cur, parent)) return true;
                cur = walker.GetParentElement(cur);
            }
            return false;
        }

        // 2 = the point lands on the target, 1 = on a container of it, 0 = on something else
        int HitKind(IUIAutomationElement target, Point p, out string what)
        {
            what = "another window";
            POINT pt = new POINT(); pt.X = p.X; pt.Y = p.Y;
            if (!Belongs(Win.WindowFromPoint(pt))) return 0;
            IUIAutomationElement hit = uia.ElementFromPoint(pt);
            if (hit == null) return 0;
            what = "\"" + Str(NameOf(hit), 60) + "\"";
            if (IsWithin(hit, target)) return 2;
            return IsWithin(target, hit) ? 1 : 0;
        }

        // Find a point that really belongs to the element, or explain why not.
        Point TargetPoint(Entry e)
        {
            Rectangle bounds = e.Chrome ? new Rectangle(Win.GetSystemMetrics(76), Win.GetSystemMetrics(77),
                Win.GetSystemMetrics(78), Win.GetSystemMetrics(79)) : PageRect();
            Rectangle vis = Rectangle.Intersect(Rct(Cur(e.El, P.Rect)), bounds);
            if (vis.Width < 2 || vis.Height < 2 || Bool(Cur(e.El, P.Offscreen)))
            {
                IUIAutomationScrollItemPattern s = e.El.GetCurrentPattern(P.ScrollItem) as IUIAutomationScrollItemPattern;
                if (s != null) { s.ScrollIntoView(); Thread.Sleep(150); }
                vis = Rectangle.Intersect(Rct(Cur(e.El, P.Rect)), bounds);
            }
            if (vis.Width < 1 || vis.Height < 1) throw new Exception("element is not visible on screen (try browser_scroll)");

            Point center = new Point(vis.X + vis.Width / 2, vis.Y + vis.Height / 2);
            Point[] tries = { center,
                new Point(vis.X + Math.Min(6, vis.Width / 2), vis.Y + Math.Min(6, vis.Height / 2)),
                new Point(vis.Right - 1 - Math.Min(6, vis.Width / 2), vis.Bottom - 1 - Math.Min(6, vis.Height / 2)) };
            string what = "";
            Point? container = null;
            for (int round = 0; round < 2; round++)
            {
                foreach (Point p in tries)
                {
                    int k = HitKind(e.El, p, out what);
                    if (k == 2) return p;
                    if (k == 1 && container == null) container = p;
                }
                Thread.Sleep(60); // the browser updates its hit test a moment late
            }
            if (container != null) return container.Value;
            throw new Exception("click blocked: element is covered by " + what);
        }

        void RequirePageFocus()
        {
            IUIAutomationElement f = uia.GetFocusedElement();
            IUIAutomationElement doc = Document();
            if (f != null && doc != null && IsWithin(f, doc)) return;
            // a dialog owned by the browser is also fine
            IntPtr fg = Win.GetForegroundWindow();
            if (fg != hwnd && Belongs(fg)) return;
            if (doc != null) { doc.SetFocus(); Thread.Sleep(60); f = uia.GetFocusedElement(); }
            if (f == null || doc == null || !IsWithin(f, doc))
                throw new Exception("keyboard focus is in the browser's own toolbar, not the page. Click something in the page first.");
        }

        static void WriteJsonStr(StringBuilder sb, string s)
        {
            sb.Append('"');
            if (!string.IsNullOrEmpty(s))
            {
                for (int i = 0; i < s.Length; i++)
                {
                    char c = s[i];
                    if (c == '"') sb.Append("\\\"");
                    else if (c == '\\') sb.Append("\\\\");
                    else if (c == '\b') sb.Append("\\b");
                    else if (c == '\f') sb.Append("\\f");
                    else if (c == '\n') sb.Append("\\n");
                    else if (c == '\r') sb.Append("\\r");
                    else if (c == '\t') sb.Append("\\t");
                    else if (c < 0x20) sb.Append("\\u" + ((int)c).ToString("x4"));
                    else sb.Append(c);
                }
            }
            sb.Append('"');
        }

        // ---------- snapshot ----------
        void AddNodeRow(IUIAutomationElement e, int parent, bool chrome, bool light, StringBuilder rows, ref int count)
        {
            int ctype = Int(e.GetCachedPropertyValue(P.ControlType));
            bool focusable = Bool(e.GetCachedPropertyValue(P.Focusable));
            bool password = Bool(e.GetCachedPropertyValue(P.Password));
            int id = 0;
            if (!light || chrome || focusable || ctype != 50020)
            {
                int[] rt = e.GetCachedPropertyValue(P.RuntimeId) as int[];
                string key = rt == null ? "" : string.Join(".", Array.ConvertAll(rt, delegate(int x) { return x.ToString(); }));
                id = Register(e, key, chrome);
            }
            string value = Str(e.GetCachedPropertyValue(P.Value), 500);
            if (password && value.Length > 0) value = "\u2022\u2022\u2022"; // passwords never leave this process
            Rectangle r = Rct(e.GetCachedPropertyValue(P.Rect));
            int flags = 0;
            if (Bool(e.GetCachedPropertyValue(P.Enabled))) flags |= 1;
            if (Bool(e.GetCachedPropertyValue(P.Offscreen))) flags |= 2;
            if (password) flags |= 4;
            if (Bool(e.GetCachedPropertyValue(P.Focused))) flags |= 8;
            object tog = e.GetCachedPropertyValue(P.ToggleState);
            if ((tog is int && (int)tog == 1) || Bool(e.GetCachedPropertyValue(P.Selected))) flags |= 16;
            if (focusable) flags |= 32;
            if (chrome) flags |= 64;

            if (count > 0) rows.Append(',');
            rows.Append('[').Append(id).Append(',').Append(parent).Append(',').Append(ctype).Append(',');
            WriteJsonStr(rows, Str(e.GetCachedPropertyValue(P.Name), 300)); rows.Append(',');
            WriteJsonStr(rows, Str(e.GetCachedPropertyValue(P.AriaRole), 40)); rows.Append(',');
            rows.Append(r.X).Append(',').Append(r.Y).Append(',').Append(r.Width).Append(',').Append(r.Height).Append(',');
            WriteJsonStr(rows, value); rows.Append(',');
            rows.Append(flags).Append(',').Append(Int(e.GetCachedPropertyValue(P.Landmark))).Append(',').Append(Int(e.GetCachedPropertyValue(P.Heading))).Append(']');
            count++;
        }

        void WalkRows(IUIAutomationElement e, int parent, bool chrome, bool light, StringBuilder rows, ref int count, int depth)
        {
            if (count >= MaxNodes || depth > 80) return;
            int me = count;
            AddNodeRow(e, parent, chrome, light, rows, ref count);
            IUIAutomationElementArray kids = e.GetCachedChildren();
            if (kids == null) return;
            int len = kids.get_Length();
            for (int i = 0; i < len; i++) WalkRows(kids.GetElement(i), me, chrome, light, rows, ref count, depth + 1);
        }

        // The browser's own UI (tabs, address bar, in-window dialogs). Stops at web pages.
        void ScanChromeRows(List<object[]> tabs, StringBuilder rows, ref int count, out string address)
        {
            address = "";
            Queue<object[]> q = new Queue<object[]>();
            q.Enqueue(new object[] { uia.ElementFromHandle(hwnd), false, 0 });
            int seen = 0;
            while (q.Count > 0 && seen < 400)
            {
                object[] item = q.Dequeue();
                IUIAutomationElement parent = ((IUIAutomationElement)item[0]).BuildUpdatedCache(shallowCache);
                IUIAutomationElementArray kids = parent.GetCachedChildren();
                if (kids == null) continue;
                for (int i = 0; i < kids.get_Length(); i++)
                {
                    IUIAutomationElement c = kids.GetElement(i);
                    seen++;
                    int type = Int(c.GetCachedPropertyValue(P.ControlType));
                    if (type == P.Document) continue;
                    if (Str(c.GetCachedPropertyValue(P.ClassName), 60) == "#32770") continue; // file dialog: handled apart
                    bool inDialog = (bool)item[1] || type == P.Window;
                    if (type == P.TabItem)
                    {
                        int[] rt = c.GetCachedPropertyValue(P.RuntimeId) as int[];
                        string key = rt == null ? "" : string.Join(".", Array.ConvertAll(rt, delegate(int x) { return x.ToString(); }));
                        tabs.Add(new object[] { Register(c, key, true), Str(c.GetCachedPropertyValue(P.Name), 200), Bool(c.GetCachedPropertyValue(P.Selected)) });
                        continue;
                    }
                    if (type == P.Edit && !inDialog && (Str(c.GetCachedPropertyValue(P.ClassName), 60).Contains("Omnibox")
                        || Str(c.GetCachedPropertyValue(P.Name), 100).IndexOf("Address", StringComparison.OrdinalIgnoreCase) >= 0))
                        address = Str(c.GetCachedPropertyValue(P.Value), 2000);
                    if (inDialog && count < MaxNodes) AddNodeRow(c, -1, true, false, rows, ref count);
                    if ((int)item[2] < 14) q.Enqueue(new object[] { c, inDialog, (int)item[2] + 1 });
                }
            }
        }

        List<IntPtr> Popups()
        {
            List<IntPtr> list = new List<IntPtr>();
            Win.EnumWindows(delegate(IntPtr h, IntPtr l)
            {
                if (h != hwnd && Win.IsWindowVisible(h) && Win.GetAncestor(h, 3) == hwnd) list.Add(h);
                return true;
            }, IntPtr.Zero);
            return list;
        }

        static string PageUrl(string docValue, string address)
        {
            if (docValue.Contains("://") || docValue.StartsWith("about:")) return docValue;
            if (address.Length == 0 || address.Contains(" ")) return "";
            return address.Contains("://") || address.StartsWith("about:") ? address : "https://" + address;
        }

        bool FileDialogOpen()
        {
            foreach (IntPtr p in Popups()) if (ClassOf(p) == "#32770") return true;
            return false;
        }

        // separate AI profile only: follow a window the site opened (login pop-ups)
        void FollowPopup()
        {
            IntPtr front = Win.GetForegroundWindow();
            if (!mine && front != hwnd && ClassOf(front) == "Chrome_WidgetWin_1" && Win.GetWindow(front, 4) == IntPtr.Zero
                && PidOf(front) == browserPid && TitleOf(front).Length > 0)
            {
                hwnd = front; lastTabs = null; InvalidateDoc();
            }
        }

        // cheap "did anything move?" check: the page tree is not read
        object State()
        {
            NeedWindow();
            FollowPopup();
            IUIAutomationElement doc = Document();
            string value = doc == null ? "" : Str(Cur(doc, P.Value), 2000);
            string title = doc == null ? "" : NameOf(doc);
            long seq = Interlocked.Read(ref changeSeq);
            int quietMs = hasEvents ? (int)Math.Max(0, Math.Round(ElapsedMs(Interlocked.Read(ref lastChangeTick)))) : -1;
            return new Dictionary<string, object> {
                { "url", PageUrl(value, lastAddress) }, { "title", title }, { "popups", Popups().Count },
                { "seq", seq }, { "quietMs", quietMs }, { "hasEvents", hasEvents }
            };
        }

        object Snapshot(Dictionary<string, object> a)
        {
            NeedWindow();
            FollowPopup();
            if (byId.Count > 12000) { byId.Clear(); idByKey.Clear(); lastTabs = null; }
            bool light = a.ContainsKey("light") && Bool(a["light"]);
            StringBuilder rows = new StringBuilder(16384);
            int count = 0;
            List<object[]> tabs = new List<object[]>();
            string docValue = "", docName = "";
            Rectangle page = Rectangle.Empty;
            IUIAutomationElement doc = null;
            // the browser switches its page tree on lazily: give it a few short tries (skip looping on about:blank)
            for (int attempt = 0; attempt < 3; attempt++)
            {
                rows.Length = 0;
                count = 0;
                try
                {
                    doc = Document();
                    if (doc != null)
                    {
                        IUIAutomationElement c = doc.BuildUpdatedCache(deepCache);
                        WalkRows(c, -1, false, light, rows, ref count, 0);
                        docValue = Str(c.GetCachedPropertyValue(P.Value), 2000);
                        docName = Str(c.GetCachedPropertyValue(P.Name), 300);
                        page = Rct(c.GetCachedPropertyValue(P.Rect));
                        if (count > 1 || docValue == "about:blank") break;
                    }
                }
                catch (COMException) { InvalidateDoc(); }
                if (attempt < 2) Thread.Sleep(80);
            }
            List<IntPtr> popups = Popups();
            // reading the browser's own toolbar takes many calls, so do it only when it can matter
            if (lastTabs == null || popups.Count > 0 || (a.ContainsKey("full") && Bool(a["full"])))
            {
                ScanChromeRows(tabs, rows, ref count, out lastAddress);
                lastTabs = new List<object>(tabs.Count);
                for (int i = 0; i < tabs.Count; i++) lastTabs.Add(tabs[i]);
            }
            else
            {
                for (int i = 0; i < lastTabs.Count; i++) tabs.Add((object[])lastTabs[i]);
            }
            bool fileDialog = false;
            foreach (IntPtr p in popups)
            {
                try
                {
                    if (ClassOf(p) == "#32770")
                    {
                        // never list your files to the model: show only the Cancel button
                        fileDialog = true;
                        IUIAutomationElement cancel = uia.ElementFromHandle(p).FindFirst(P.Children, uia.CreatePropertyCondition(P.AutomationId, "2"));
                        if (cancel != null) AddNodeRow(cancel.BuildUpdatedCache(shallowCache), -1, true, false, rows, ref count);
                        continue;
                    }
                    WalkRows(uia.ElementFromHandle(p).BuildUpdatedCache(deepCache), -1, true, false, rows, ref count, 0);
                }
                catch (COMException) { } // popup closed while we were reading it
            }
            int scrollPct = -1; // how far down the page is, 0 to 100
            if (doc != null)
            {
                try
                {
                    if (Bool(Cur(doc, P.ScrollAvailable)))
                    {
                        object at = Cur(doc, P.ScrollPercent);
                        if (at is double && (double)at >= 0) scrollPct = (int)Math.Round((double)at);
                    }
                }
                catch (COMException) { InvalidateDoc(); }
            }
            long seq = Interlocked.Read(ref changeSeq);
            StringBuilder jsonOut = new StringBuilder(rows.Length + 512);
            jsonOut.Append("{\"fileDialog\":").Append(fileDialog ? "true" : "false");
            jsonOut.Append(",\"title\":"); WriteJsonStr(jsonOut, docName.Length > 0 ? docName : TitleOf(hwnd));
            jsonOut.Append(",\"url\":"); WriteJsonStr(jsonOut, PageUrl(docValue, lastAddress));
            jsonOut.Append(",\"popups\":").Append(popups.Count);
            jsonOut.Append(",\"seq\":").Append(seq);
            jsonOut.Append(",\"scroll\":").Append(scrollPct);
            jsonOut.Append(",\"page\":{\"x\":").Append(page.X).Append(",\"y\":").Append(page.Y).Append(",\"w\":").Append(page.Width).Append(",\"h\":").Append(page.Height).Append('}');
            jsonOut.Append(",\"rows\":[").Append(rows).Append(']');
            jsonOut.Append(",\"tabs\":[");
            for (int i = 0; i < tabs.Count; i++)
            {
                if (i > 0) jsonOut.Append(',');
                object[] t = tabs[i];
                jsonOut.Append('[').Append(t[0]).Append(',');
                WriteJsonStr(jsonOut, (string)t[1]);
                jsonOut.Append(',').Append(((bool)t[2]) ? "1" : "0").Append(']');
            }
            jsonOut.Append("],\"truncated\":").Append(count >= MaxNodes ? "true" : "false").Append('}');
            return new RawJson { Text = jsonOut.ToString() };
        }

        // ---------- actions ----------
        object Click(Dictionary<string, object> a)
        {
            Foreground();
            Entry e = Get(a, "id", "expect");
            if (!Bool(Cur(e.El, P.Enabled))) throw new Exception("element is disabled");
            string button = a.ContainsKey("button") ? (string)a["button"] : "left";
            int count = a.ContainsKey("count") ? Math.Max(1, Math.Min(3, Convert.ToInt32(a["count"]))) : 1;
            int hold = a.ContainsKey("holdMs") ? Math.Max(0, Math.Min(8000, Convert.ToInt32(a["holdMs"]))) : 0;
            ClickPoint(TargetPoint(e), button, count, hold);
            return null;
        }

        object Hover(Dictionary<string, object> a)
        {
            Foreground();
            MoveTo(TargetPoint(Get(a, "id", "expect")));
            return null;
        }

        object TypeInto(Dictionary<string, object> a)
        {
            Foreground();
            Entry e = Get(a, "id", "expect");
            string text = (string)a["text"];
            bool onlyPw = a.ContainsKey("onlyIfPassword") && Bool(a["onlyIfPassword"]);
            bool isSecret = a.ContainsKey("isSecret") && Bool(a["isSecret"]);
            if (onlyPw && !Bool(Cur(e.El, P.Password)))
                throw new Exception("this secret may only be typed into a password field");
            ClickPoint(TargetPoint(e), "left", 1, 0);
            Thread.Sleep(40);
            IUIAutomationElement f = uia.GetFocusedElement();
            if (f == null || !IsWithin(f, e.El))
            {
                e.El.SetFocus(); Thread.Sleep(60); f = uia.GetFocusedElement();
                if (f == null || !IsWithin(f, e.El)) throw new Exception("could not put the cursor in that field");
            }
            GuardTyping();
            Chord(new int[] { 0x11 }, 'A');
            Chord(new int[0], 0x2E); // Delete the old content
            if (onlyPw && !Bool(Cur(e.El, P.Password)))
                throw new Exception("this secret may only be typed into a password field");
            TypeText(text, isSecret);
            Dictionary<string, object> res = new Dictionary<string, object>();
            res["matches"] = true;
            if (Bool(a["submit"])) { GuardTyping(); Thread.Sleep(30); Chord(new int[0], 0x0D); }
            else if (!isSecret && !Bool(Cur(e.El, P.Password)))
            {
                Thread.Sleep(50);
                string now = Cur(e.El, P.Value) as string;
                if (now != null) res["matches"] = now.Replace("\r", "").TrimEnd('\n') == text.Replace("\r", "").Replace('\t', ' ').TrimEnd('\n');
            }
            return res;
        }

        static int VkOf(string key)
        {
            switch (key)
            {
                case "Enter": return 0x0D; case "Tab": return 0x09; case "Escape": return 0x1B;
                case "Backspace": return 0x08; case "Delete": return 0x2E; case "Space": return 0x20;
                case "ArrowLeft": return 0x25; case "ArrowUp": return 0x26; case "ArrowRight": return 0x27;
                case "ArrowDown": return 0x28; case "Home": return 0x24; case "End": return 0x23;
                case "PageUp": return 0x21; case "PageDown": return 0x22;
            }
            if (key == "A" || key == "Z" || key == "Y") return key[0];
            throw new Exception("key not allowed: " + key);
        }

        object Press(Dictionary<string, object> a)
        {
            Foreground();
            RequirePageFocus();
            string key = (string)a["key"];
            bool ctrl = Bool(a["ctrl"]), shift = Bool(a["shift"]);
            if (key.Length == 1 && !ctrl) { TypeText(key, false); return null; }
            List<int> mods = new List<int>();
            if (ctrl) mods.Add(0x11);
            if (shift) mods.Add(0x10);
            int vk = VkOf(key); // Alt and Windows keys are not reachable at all
            GuardTyping();
            Chord(mods.ToArray(), vk);
            return null;
        }

        object Scroll(Dictionary<string, object> a)
        {
            Foreground();
            Point p;
            int height = PageRect().Height;
            if (a.ContainsKey("id"))
            {
                Entry e = Get(a, "id", "expect");
                p = TargetPoint(e);
                height = Math.Min(height, Rct(Cur(e.El, P.Rect)).Height);
            }
            else { Rectangle r = PageRect(); p = new Point(r.X + r.Width / 2, r.Y + r.Height / 2); }
            MoveTo(p);
            POINT c; Win.GetCursorPos(out c);
            if (!Belongs(Win.WindowFromPoint(c))) throw new Exception("another program's window is over the page");
            int px;
            if (a.ContainsKey("screen"))
            {
                // "one screen" must not skip content on 125% / 150% displays
                double zoom = Math.Max(96u, Win.GetDpiForWindow(hwnd)) / 96.0;
                px = Convert.ToInt32(a["screen"]) * Math.Max(100, (int)(height * 0.8 / zoom));
            }
            else px = Convert.ToInt32(a["px"]);
            int notches = Math.Max(1, Math.Min(100, (int)Math.Round(Math.Abs(px) / 100.0)));
            uint delta = unchecked((uint)(px > 0 ? -120 : 120));
            for (int i = 0; i < notches; )
            {
                CheckStop();
                int batch = Math.Min(4, notches - i);
                INPUT[] evs = new INPUT[batch];
                for (int j = 0; j < batch; j++) evs[j] = Mouse(0x800, 0, 0, delta);
                Send(evs);
                i += batch;
                if (i < notches) Thread.Sleep(4);
            }
            return null;
        }

        object Drag(Dictionary<string, object> a)
        {
            Foreground();
            Entry from = Get(a, "id", "expect"), to = Get(a, "toId", "toExpect");
            TargetPoint(from); Point end = TargetPoint(to); Point start = TargetPoint(from);
            MoveTo(start);
            POINT s = new POINT(); s.X = start.X; s.Y = start.Y;
            if (!Belongs(Win.WindowFromPoint(s))) throw new Exception("another program's window is over the page");
            Send(Mouse(0x2, 0, 0, 0));
            try
            {
                Thread.Sleep(80);
                for (int i = 1; i <= 15; i++)
                {
                    MoveTo(new Point(start.X + (end.X - start.X) * i / 15, start.Y + (end.Y - start.Y) * i / 15));
                    Thread.Sleep(10);
                }
                Thread.Sleep(80);
            }
            finally { Send(Mouse(0x4, 0, 0, 0)); } // always release the button
            return null;
        }

        bool IsOn(IUIAutomationElement e)
        {
            object t = Cur(e, P.ToggleState);
            return (t is int && (int)t == 1) || Bool(Cur(e, P.Selected));
        }

        object Check(Dictionary<string, object> a)
        {
            Foreground();
            Entry e = Get(a, "id", "expect");
            bool want = Bool(a["checked"]);
            if (IsOn(e.El) == want) return null;
            try { ClickPoint(TargetPoint(e), "left", 1, 0); }
            catch (Exception ex) { if (!ex.Message.StartsWith("click blocked") && !ex.Message.StartsWith("element is not")) throw; }
            Thread.Sleep(100);
            if (IsOn(e.El) == want) return null;
            // custom-styled boxes hide the real input: use the accessibility action instead
            IUIAutomationTogglePattern t = e.El.GetCurrentPattern(P.Toggle) as IUIAutomationTogglePattern;
            IUIAutomationSelectionItemPattern s = e.El.GetCurrentPattern(P.SelectionItem) as IUIAutomationSelectionItemPattern;
            if (t != null) t.Toggle(); else if (s != null && want) s.Select();
            Thread.Sleep(100);
            if (IsOn(e.El) != want) throw new Exception("the box did not change state");
            return null;
        }

        IUIAutomationElement FindOption(IUIAutomationElement box, IUIAutomationCondition byName)
        {
            IUIAutomationElement item = box.FindFirst(P.Descendants, byName);
            if (item != null) return item;
            foreach (IntPtr p in Popups())
            {
                item = uia.ElementFromHandle(p).FindFirst(P.Descendants, byName);
                if (item != null) return item;
            }
            return null;
        }

        object Select(Dictionary<string, object> a)
        {
            Foreground();
            Entry e = Get(a, "id", "expect");
            string want = (string)a["value"];
            IUIAutomationCondition byName = uia.CreatePropertyCondition(P.Name, want);
            IUIAutomationExpandCollapsePattern x = e.El.GetCurrentPattern(P.ExpandCollapse) as IUIAutomationExpandCollapsePattern;
            ClickPoint(TargetPoint(e), "left", 1, 0); // open it like a person would
            Thread.Sleep(150);
            IUIAutomationElement item = FindOption(e.El, byName);
            if (item == null && x != null) { x.Expand(); Thread.Sleep(150); item = FindOption(e.El, byName); }
            if (item == null)
            {
                GuardTyping(); Chord(new int[0], 0x1B);
                throw new Exception("no option named \"" + want + "\"");
            }
            IUIAutomationScrollItemPattern sc = item.GetCurrentPattern(P.ScrollItem) as IUIAutomationScrollItemPattern;
            if (sc != null) { sc.ScrollIntoView(); Thread.Sleep(60); }
            IUIAutomationSelectionItemPattern sel = item.GetCurrentPattern(P.SelectionItem) as IUIAutomationSelectionItemPattern;
            IUIAutomationInvokePattern inv = item.GetCurrentPattern(P.Invoke) as IUIAutomationInvokePattern;
            if (inv != null) inv.Invoke(); else if (sel != null) sel.Select();
            else
            {
                Entry o = new Entry(); o.El = item; o.Chrome = true;
                ClickPoint(TargetPoint(o), "left", 1, 0);
            }
            Thread.Sleep(120);
            string now = Cur(e.El, P.Value) as string;
            if (now != want)
            {
                // list still open: Enter commits the highlighted row
                GuardTyping(); Chord(new int[0], 0x0D); Thread.Sleep(120);
                now = Cur(e.El, P.Value) as string;
            }
            try { if (x != null) x.Collapse(); } catch (COMException) { } // make sure the list is closed
            if (now != null && now.Length > 0 && now != want) throw new Exception("selection did not stick, field reads \"" + Str(now, 60) + "\"");
            return null;
        }

        static string NormBarUrl(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            s = s.Trim();
            if (s.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) s = s.Substring(8);
            else if (s.StartsWith("http://", StringComparison.OrdinalIgnoreCase)) s = s.Substring(7);
            s = s.TrimEnd('/');
            return s;
        }

        static bool BarUrlMatches(string now, string want)
        {
            if (string.Equals(now, want, StringComparison.Ordinal)) return true;
            if (string.IsNullOrEmpty(now)) return false;
            return string.Equals(NormBarUrl(now), NormBarUrl(want), StringComparison.OrdinalIgnoreCase);
        }

        // ---------- address bar, history, tabs ----------
        object Navigate(Dictionary<string, object> a)
        {
            Foreground();
            string url = (string)a["url"];
            IUIAutomationElement bar = null, doc = Document();
            // Ctrl+L, then Alt+D: a page can swallow one of them
            int[][] shortcuts = { new int[] { 0x11, 'L' }, new int[] { 0x12, 'D' } };
            foreach (int[] sc in shortcuts)
            {
                Chord(new int[] { sc[0] }, sc[1]);
                for (int i = 0; i < 12 && bar == null; i++)
                {
                    Thread.Sleep(25);
                    IUIAutomationElement f = uia.GetFocusedElement();
                    // a text box that is NOT inside the web page = the address bar
                    if (f != null && Int(Cur(f, P.ControlType)) == P.Edit && (doc == null || !IsWithin(f, doc))) bar = f;
                }
                if (bar != null) break;
            }
            if (bar == null) throw new Exception("could not focus the address bar");
            string now = null;
            IUIAutomationValuePattern v = bar.GetCurrentPattern(P.ValuePattern) as IUIAutomationValuePattern;
            if (v != null)
            {
                try { v.SetValue(url); Thread.Sleep(40); now = v.get_CurrentValue(); }
                catch (COMException) { now = null; }
            }
            if (!BarUrlMatches(now, url))
            {
                GuardTyping();
                Chord(new int[] { 0x11 }, 'A');
                Chord(new int[0], 0x08);
                TypeText(url, true); // single burst so Edge autocomplete doesn't split the URL mid-type
                Thread.Sleep(50);
                GuardTyping(); Chord(new int[0], 0x2E); // drop any trailing autocomplete selection
                Thread.Sleep(30);
                now = Cur(bar, P.Value) as string;
            }
            if (!BarUrlMatches(now, url))
            {
                Chord(new int[0], 0x1B);
                throw new Exception("address bar did not accept the URL (saw \"" + Str(now, 80) + "\"), nothing was opened");
            }
            GuardTyping(); Chord(new int[0], 0x0D);
            InvalidateDoc();
            return null;
        }

        object History(Dictionary<string, object> a)
        {
            Foreground();
            string dir = (string)a["dir"];
            if (dir == "back") Chord(new int[] { 0x12 }, 0x25);
            else if (dir == "forward") Chord(new int[] { 0x12 }, 0x27);
            else Chord(new int[0], 0x74);
            InvalidateDoc();
            return null;
        }

        object Tab(Dictionary<string, object> a)
        {
            Foreground();
            string action = (string)a["action"];
            if (action == "new") Chord(new int[] { 0x11 }, 'T');
            else if (action == "close") Chord(new int[] { 0x11 }, 'W');
            else
            {
                Entry e = Get(a, "id", null);
                IUIAutomationSelectionItemPattern s = e.El.GetCurrentPattern(P.SelectionItem) as IUIAutomationSelectionItemPattern;
                if (s != null) s.Select(); else ClickPoint(TargetPoint(e), "left", 1, 0);
            }
            InvalidateDoc();
            lastTabs = null;
            return null;
        }

        // ---------- file dialog ----------
        object Upload(Dictionary<string, object> a)
        {
            NeedWindow(); CheckStop();
            string path = (string)a["path"];
            IntPtr dlg = IntPtr.Zero;
            for (int i = 0; i < 40 && dlg == IntPtr.Zero; i++)
            {
                foreach (IntPtr p in Popups()) if (ClassOf(p) == "#32770") dlg = p;
                if (dlg == IntPtr.Zero) Thread.Sleep(100);
            }
            if (dlg == IntPtr.Zero) throw new Exception("no file dialog is open. Click the page's upload button first.");
            IUIAutomationElement root = uia.ElementFromHandle(dlg);
            IUIAutomationElementArray found = root.FindAll(P.Descendants, uia.CreatePropertyCondition(P.AutomationId, "1148"));
            IUIAutomationElement box = null;
            for (int i = 0; found != null && i < found.get_Length(); i++)
            {
                IUIAutomationElement c = found.GetElement(i);
                if (box == null || Int(Cur(c, P.ControlType)) == P.Edit) box = c;
            }
            if (box == null) throw new Exception("could not find the File name box");
            IUIAutomationValuePattern v = box.GetCurrentPattern(P.ValuePattern) as IUIAutomationValuePattern;
            if (v == null) throw new Exception("File name box cannot be filled");
            v.SetValue(path);
            Thread.Sleep(100);
            if (v.get_CurrentValue() != path) throw new Exception("File name box did not take the path");
            IUIAutomationElement open = root.FindFirst(P.Children, uia.CreatePropertyCondition(P.AutomationId, "1"));
            IUIAutomationInvokePattern inv = open == null ? null : open.GetCurrentPattern(P.Invoke) as IUIAutomationInvokePattern;
            if (inv == null) throw new Exception("could not find the Open button");
            inv.Invoke();
            return null;
        }

        // ---------- screenshot and coordinates (for canvas-style pages) ----------
        object Screenshot(Dictionary<string, object> a)
        {
            Foreground();
            if (FileDialogOpen()) throw new Exception("a file dialog is open: use browser_upload or click Cancel");
            Thread.Sleep(60);
            Rectangle r = Rectangle.Intersect(PageRect(), new Rectangle(Win.GetSystemMetrics(76), Win.GetSystemMetrics(77),
                Win.GetSystemMetrics(78), Win.GetSystemMetrics(79)));
            if (r.Width < 10 || r.Height < 10) throw new Exception("the page is not on screen");
            // shrink so the image the model sees uses the same pixels we are told to click
            double scale = Math.Min(1.0, Math.Min(1100.0 / Math.Max(r.Width, r.Height), Math.Sqrt(600000.0 / ((double)r.Width * r.Height))));
            int w = Math.Max(1, (int)(r.Width * scale)), h = Math.Max(1, (int)(r.Height * scale));
            using (Bitmap full = new Bitmap(r.Width, r.Height))
            {
                using (Graphics g = Graphics.FromImage(full))
                {
                    g.CopyFromScreen(r.X, r.Y, 0, 0, r.Size);
                    // black out whatever was masked in the text
                    if (a.ContainsKey("hide"))
                        foreach (object o in (IEnumerable)a["hide"])
                        {
                            List<int> b = new List<int>();
                            foreach (object v in (IEnumerable)o) b.Add(Convert.ToInt32(v));
                            g.FillRectangle(Brushes.Black, b[0] - r.X - 2, b[1] - r.Y - 2, b[2] + 4, b[3] + 4);
                        }
                }
                using (Bitmap small = new Bitmap(w, h))
                {
                    using (Graphics g = Graphics.FromImage(small))
                    {
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.DrawImage(full, 0, 0, w, h);
                    }
                    small.Save((string)a["file"], ImageFormat.Png);
                }
            }
            return new Dictionary<string, object> { { "w", w }, { "h", h }, { "scale", scale }, { "x", r.X }, { "y", r.Y } };
        }

        Point PagePoint(Dictionary<string, object> a)
        {
            if (FileDialogOpen()) throw new Exception("a file dialog is open: use browser_upload or click Cancel");
            Point p = new Point(Convert.ToInt32(a["x"]), Convert.ToInt32(a["y"]));
            if (!PageRect().Contains(p)) throw new Exception("that point is outside the web page");
            return p;
        }

        static bool IsInteractiveType(int t)
        {
            return t == 50000 || t == 50002 || t == 50003 || t == 50004 || t == 50005 ||
                t == 50011 || t == 50013 || t == 50015 || t == 50016 || t == 50019 || t == 50024 || t == 50031;
        }

        object Hit(Dictionary<string, object> a)
        {
            Foreground();
            Point p = PagePoint(a);
            POINT pt = new POINT(); pt.X = p.X; pt.Y = p.Y;
            IUIAutomationElement leaf = uia.ElementFromPoint(pt);
            string leafName = leaf == null ? "" : NameOf(leaf);
            string bestName = leafName;
            // Walk up past unnamed icons/spans inside buttons so confirmation checks see the real button name.
            IUIAutomationElement cur = leaf;
            for (int i = 0; cur != null && i < 8; i++)
            {
                int t = Int(Cur(cur, P.ControlType));
                if (t == P.Document) break;
                if (IsInteractiveType(t))
                {
                    string n = NameOf(cur);
                    if (n.Length > 0) { bestName = n; break; }
                }
                cur = walker.GetParentElement(cur);
            }
            return new Dictionary<string, object> { { "name", bestName }, { "leafName", leafName } };
        }

        object ClickAt(Dictionary<string, object> a)
        {
            Foreground();
            ClickPoint(PagePoint(a), (string)a["button"], Convert.ToInt32(a["count"]), 0);
            return null;
        }

        // A native Yes/No box. The model cannot click it: all its clicks are limited to the browser.
        object Confirm(Dictionary<string, object> a)
        {
            int r = Win.MessageBox(IntPtr.Zero, (string)a["text"], "Browser MCP - allow this action?",
                0x4 | 0x30 | 0x100 | 0x1000 | 0x10000 | 0x40000); // Yes/No, default No, always on top
            return new Dictionary<string, object> { { "yes", r == 6 } };
        }

        public object Dispatch(string cmd, Dictionary<string, object> a)
        {
            switch (cmd)
            {
                case "ping": return new Dictionary<string, object> { { "ok", true }, { "inputSize", Marshal.SizeOf(typeof(INPUT)) } };
                case "attach": return Attach(a);
                case "snapshot": return Snapshot(a);
                case "state": return State();
                case "click": return Click(a);
                case "hover": return Hover(a);
                case "type": return TypeInto(a);
                case "press": return Press(a);
                case "scroll": return Scroll(a);
                case "drag": return Drag(a);
                case "check": return Check(a);
                case "select": return Select(a);
                case "navigate": return Navigate(a);
                case "history": return History(a);
                case "tab": return Tab(a);
                case "upload": return Upload(a);
                case "screenshot": return Screenshot(a);
                case "hit": return Hit(a);
                case "click_at": return ClickAt(a);
                case "confirm": return Confirm(a);
                default: throw new Exception("unknown command " + cmd);
            }
        }
    }

    static class Program
    {
        static int Main()
        {
            // Without this, clicks land in the wrong place on scaled (125% / 150%) screens.
            try { if (!Win.SetProcessDpiAwarenessContext(new IntPtr(-4))) Win.SetProcessDPIAware(); }
            catch (EntryPointNotFoundException) { try { Win.SetProcessDPIAware(); } catch (Exception) { } }
            catch (DllNotFoundException) { }

            StreamReader input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            output.AutoFlush = true;
            JavaScriptSerializer json = new JavaScriptSerializer();
            json.MaxJsonLength = int.MaxValue;
            Helper helper = new Helper();

            string line;
            try
            {
                while ((line = input.ReadLine()) != null)
                {
                    if (line.Trim().Length == 0) continue;
                    Dictionary<string, object> reply = new Dictionary<string, object>();
                    object idObj = null;
                    try
                    {
                        Dictionary<string, object> req = json.Deserialize<Dictionary<string, object>>(line);
                        idObj = req["id"];
                        reply["id"] = idObj;
                        Dictionary<string, object> args = req.ContainsKey("args") ? (Dictionary<string, object>)req["args"] : new Dictionary<string, object>();
                        object data = helper.Dispatch((string)req["cmd"], args);
                        RawJson raw = data as RawJson;
                        if (raw != null)
                        {
                            output.WriteLine("{\"id\":" + json.Serialize(idObj) + ",\"ok\":true,\"data\":" + raw.Text + "}");
                            continue;
                        }
                        reply["data"] = data;
                        reply["ok"] = true;
                    }
                    catch (COMException ex)
                    {
                        reply["ok"] = false;
                        reply["error"] = (uint)ex.ErrorCode == 0x80040201 ? "STALE: the element disappeared, take a new snapshot" : "UI Automation error 0x" + ex.ErrorCode.ToString("X8");
                    }
                    catch (Exception ex) { reply["ok"] = false; reply["error"] = ex.Message; }
                    output.WriteLine(json.Serialize(reply));
                }
            }
            finally { helper.Dispose(); }
            return 0;
        }
    }
}
