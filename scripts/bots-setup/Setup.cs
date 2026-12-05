// Mtrini Bots installer for Windows: one window in the app's own look.
// WPF on .NET Framework 4.8 (part of Windows 10 and 11), compiled by scripts/build-bots-setup.ps1 with the
// csc.exe that ships with Windows, so it needs nothing extra on the user's PC or in CI. C# 5 only.
//
//   MtriniBots-Setup-<version>.exe              install or update, in a window
//   ... --silent                                install with no window (exit code 0 when it worked)
//   uninstall.exe --uninstall [--silent]        remove the app (your bots and their files stay)
//   ... --test-root <folder>                    install into <folder>\app with shortcuts in <folder>\shortcuts and
//                                               its own uninstall entry, so a test never touches the real install
//
// The app goes to %LOCALAPPDATA%\Programs\MtriniBots, per user, without admin rights. Bots, memory, settings and
// files live in %USERPROFILE%\.mtrini, which this installer never touches. Installs made by the old Inno Setup
// installer (0.1, 0.2) are taken over: same folder, its uninstall entry and files are replaced by ours.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using Microsoft.Win32;

namespace MtriniBotsSetup
{
    static class Paths
    {
        public const string AppName = "Mtrini Bots";
        public const string ExeName = "MtriniBots.exe";
        public const string UninstallerName = "uninstall.exe";
        public const string OldInnoKey = "{7A2C91D4-5E3B-4F8A-9D16-MTRINIBOTS01}_is1";
        const string UninstallRoot = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\";

        public static string TestRoot;  // set by --test-root

        public static string DefaultDir
        {
            get
            {
                if (TestRoot != null) return System.IO.Path.Combine(TestRoot, "app");
                return System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "MtriniBots");
            }
        }
        public static string StartMenuDir
        {
            get { return TestRoot != null ? System.IO.Path.Combine(TestRoot, "shortcuts", "start") : Environment.GetFolderPath(Environment.SpecialFolder.Programs); }
        }
        public static string DesktopDir
        {
            get { return TestRoot != null ? System.IO.Path.Combine(TestRoot, "shortcuts", "desktop") : Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory); }
        }
        public static string UninstallKey { get { return UninstallRoot + (TestRoot != null ? "MtriniBots.Test" : "MtriniBots"); } }
        public static string OldUninstallKey { get { return UninstallRoot + OldInnoKey; } }
        public static string DataDir
        {
            get { return System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".mtrini", "bots"); }
        }

        /// The folder of an install already on this PC (ours or the old Inno one), or null.
        public static string Installed()
        {
            foreach (string key in new[] { UninstallKey, TestRoot != null ? null : OldUninstallKey })
            {
                if (key == null) continue;
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(key))
                {
                    if (k == null) continue;
                    string dir = k.GetValue("InstallLocation") as string;
                    if (!string.IsNullOrEmpty(dir) && Directory.Exists(dir)) return dir.TrimEnd('\\');
                }
            }
            return null;
        }
    }

    /// The work itself. Reports progress (0..1) and a short status line; throws with a readable message.
    class Installer
    {
        public string Dir;
        public bool Desktop = true;
        public Action<double, string> Progress = delegate { };

        public static long PayloadSize()
        {
            using (Stream s = Payload()) using (ZipArchive z = new ZipArchive(s, ZipArchiveMode.Read))
            {
                long n = 0;
                foreach (ZipArchiveEntry e in z.Entries) n += e.Length;
                return n;
            }
        }

        static Stream Payload()
        {
            Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip");
            if (s == null) throw new InvalidOperationException("This installer has no app inside it. Download it again from compiwer.ai/bots.");
            return s;
        }

        public void Install()
        {
            string dir = System.IO.Path.GetFullPath(Dir).TrimEnd('\\');
            Progress(0, "Getting ready");
            StopApp(dir);

            // Unpack next to the old version first, so a failed or cancelled install leaves the old one working.
            string fresh = dir + ".new";
            string old = dir + ".old";
            Retry(delegate { if (Directory.Exists(fresh)) Directory.Delete(fresh, true); });
            Retry(delegate { if (Directory.Exists(old)) Directory.Delete(old, true); });
            Directory.CreateDirectory(fresh);
            using (Stream s = Payload()) using (ZipArchive z = new ZipArchive(s, ZipArchiveMode.Read))
            {
                long total = 0, done = 0;
                foreach (ZipArchiveEntry e in z.Entries) total += e.Length;
                string root = System.IO.Path.GetFullPath(fresh) + System.IO.Path.DirectorySeparatorChar;
                byte[] buf = new byte[1 << 16];
                foreach (ZipArchiveEntry e in z.Entries)
                {
                    // .NET Framework zips may use "\" between folders; a name ending in a separator is a folder.
                    string name = e.FullName.Replace('\\', '/');
                    string target = System.IO.Path.GetFullPath(System.IO.Path.Combine(fresh, name.Replace('/', System.IO.Path.DirectorySeparatorChar)));
                    if (!target.StartsWith(root, StringComparison.OrdinalIgnoreCase)) continue;  // never write outside the folder
                    if (name.EndsWith("/") || e.Name.Length == 0) { Directory.CreateDirectory(target); continue; }
                    Directory.CreateDirectory(System.IO.Path.GetDirectoryName(target));
                    using (Stream from = e.Open()) using (FileStream to = File.Create(target))
                    {
                        int n;
                        while ((n = from.Read(buf, 0, buf.Length)) > 0)
                        {
                            to.Write(buf, 0, n);
                            done += n;
                            Progress(0.04 + 0.86 * done / Math.Max(1, total), "Copying files");
                        }
                    }
                }
            }
            File.Copy(Assembly.GetExecutingAssembly().Location, System.IO.Path.Combine(fresh, Paths.UninstallerName), true);

            Progress(0.92, "Putting it in place");
            StopApp(dir);
            Swap(dir, fresh, old);
            try { if (Directory.Exists(old)) Directory.Delete(old, true); } catch { }  // a locked leftover is harmless
            try { if (Directory.Exists(fresh)) Directory.Delete(fresh, true); } catch { }

            Progress(0.96, "Adding shortcuts");
            string exe = System.IO.Path.Combine(dir, Paths.ExeName);
            RemoveOldInno();
            Shortcut(System.IO.Path.Combine(Paths.StartMenuDir, Paths.AppName + ".lnk"), exe);
            string desk = System.IO.Path.Combine(Paths.DesktopDir, Paths.AppName + ".lnk");
            if (Desktop) Shortcut(desk, exe); else if (File.Exists(desk)) File.Delete(desk);
            Register(dir, exe);
            Progress(1, "Done");
        }

        public void Uninstall()
        {
            string dir = System.IO.Path.GetFullPath(Dir).TrimEnd('\\');
            Progress(0.1, "Closing Mtrini Bots");
            StopApp(dir);
            Progress(0.3, "Removing files");
            if (Directory.Exists(dir))
            {
                // Files first (these must go), then folders. A folder that something else holds open (an Explorer
                // window, a file watcher) goes at the next sign-in instead.
                string keep = System.IO.Path.Combine(dir, ".mtrini") + "\\";
                bool kept = false;
                foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
                {
                    if (f.StartsWith(keep, StringComparison.OrdinalIgnoreCase)) { kept = true; continue; }  // not ours to delete
                    string file = f;
                    Retry(delegate { File.SetAttributes(file, FileAttributes.Normal); File.Delete(file); });
                }
                RemoveEmptyFolders(dir, true);
                if (Directory.Exists(dir) && !kept && Paths.TestRoot == null)
                    using (RegistryKey once = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\RunOnce"))
                        once.SetValue("MtriniBotsCleanup", "cmd.exe /c rmdir /s /q \"" + dir + "\"");
            }
            Progress(0.8, "Removing shortcuts");
            foreach (string lnk in new[] { System.IO.Path.Combine(Paths.StartMenuDir, Paths.AppName + ".lnk"), System.IO.Path.Combine(Paths.DesktopDir, Paths.AppName + ".lnk") })
                if (File.Exists(lnk)) File.Delete(lnk);
            if (Paths.TestRoot == null)
            {
                using (RegistryKey run = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                    if (run != null && run.GetValue("MtriniBots") != null) run.DeleteValue("MtriniBots");  // "Start when I sign in"
            }
            Registry.CurrentUser.DeleteSubKeyTree(Paths.UninstallKey, false);
            Progress(1, "Done");
        }

        /// Close Mtrini Bots if it runs from this folder, so its files can be replaced. Bots resume when it starts again.
        static void StopApp(string dir)
        {
            string prefix = dir.TrimEnd('\\') + "\\";
            foreach (Process p in Process.GetProcessesByName("MtriniBots"))
            {
                try
                {
                    string path = p.MainModule.FileName;
                    if (!path.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;
                    if (!p.CloseMainWindow() || !p.WaitForExit(4000)) { p.Kill(); p.WaitForExit(8000); }
                }
                catch { }
            }
        }

        /// The old Inno Setup install: its uninstall entry, uninstaller files and Start menu folder. Our own replace them.
        static void RemoveOldInno()
        {
            if (Paths.TestRoot != null) return;
            string innoDir = null;
            using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Paths.OldUninstallKey))
                if (k != null) innoDir = k.GetValue("InstallLocation") as string;
            Registry.CurrentUser.DeleteSubKeyTree(Paths.OldUninstallKey, false);
            if (!string.IsNullOrEmpty(innoDir))
                foreach (string f in new[] { "unins000.exe", "unins000.dat" })
                    try { File.Delete(System.IO.Path.Combine(innoDir, f)); } catch { }
            string group = System.IO.Path.Combine(Paths.StartMenuDir, Paths.AppName);
            try { if (Directory.Exists(group)) Directory.Delete(group, true); } catch { }
        }

        static void Register(string dir, string exe)
        {
            long kb = 0;
            foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories)) kb += new FileInfo(f).Length / 1024;
            string un = System.IO.Path.Combine(dir, Paths.UninstallerName);
            using (RegistryKey k = Registry.CurrentUser.CreateSubKey(Paths.UninstallKey))
            {
                k.SetValue("DisplayName", Paths.AppName);
                k.SetValue("DisplayVersion", BuildInfo.Version);
                k.SetValue("Publisher", "Compiwer AI");
                k.SetValue("DisplayIcon", exe);
                k.SetValue("InstallLocation", dir);
                k.SetValue("URLInfoAbout", "https://www.compiwer.ai/bots");
                k.SetValue("UninstallString", "\"" + un + "\" --uninstall");
                k.SetValue("QuietUninstallString", "\"" + un + "\" --uninstall --silent");
                k.SetValue("EstimatedSize", (int)Math.Min(int.MaxValue, kb), RegistryValueKind.DWord);
                k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
        }

        static void Shortcut(string lnk, string target)
        {
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(lnk));
            Type t = Type.GetTypeFromProgID("WScript.Shell");
            object shell = Activator.CreateInstance(t);
            try
            {
                object sc = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnk });
                Type st = sc.GetType();
                st.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { target });
                st.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { System.IO.Path.GetDirectoryName(target) });
                st.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { target + ",0" });
                st.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { "Bots that work for you, on your PC" });
                st.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
            }
            finally { System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shell); }
        }

        /// Files can stay locked for a moment after a process exits (antivirus, the search indexer). Try a few times.
        /// Put the unpacked app (fresh) where the old one is (dir). Renaming whole folders is quickest, but Windows
        /// refuses when anything holds a folder inside open, so then it goes file by file, undoing it all on failure.
        /// A ".mtrini" folder the app may have made next to itself is kept as it is.
        static void Swap(string dir, string fresh, string old)
        {
            if (!Directory.Exists(dir)) { Retry(delegate { Directory.Move(fresh, dir); }); return; }
            string keep = System.IO.Path.Combine(dir, ".mtrini");
            bool renamed = false;
            for (int i = 0; i < 3 && !renamed; i++)
            {
                try { Directory.Move(dir, old); renamed = true; }
                catch (IOException) { Thread.Sleep(500); }
                catch (UnauthorizedAccessException) { Thread.Sleep(500); }
            }
            if (renamed)
            {
                string kept = System.IO.Path.Combine(old, ".mtrini");
                try
                {
                    if (Directory.Exists(kept)) Directory.Move(kept, System.IO.Path.Combine(fresh, ".mtrini"));
                    Retry(delegate { Directory.Move(fresh, dir); });
                }
                catch
                {
                    string back = System.IO.Path.Combine(fresh, ".mtrini");
                    try { if (!Directory.Exists(kept) && Directory.Exists(back)) Directory.Move(back, kept); } catch { }
                    try { if (!Directory.Exists(dir)) Directory.Move(old, dir); } catch { }  // the old version keeps working
                    throw;
                }
                return;
            }

            List<string[]> moved = new List<string[]>();  // { from, to }, to undo
            try
            {
                foreach (string f in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
                {
                    if (f.StartsWith(keep + "\\", StringComparison.OrdinalIgnoreCase)) continue;
                    MoveFile(f, old + f.Substring(dir.Length), moved);
                }
                foreach (string f in Directory.GetFiles(fresh, "*", SearchOption.AllDirectories))
                    MoveFile(f, dir + f.Substring(fresh.Length), moved);
            }
            catch
            {
                for (int i = moved.Count - 1; i >= 0; i--)
                    try { File.Move(moved[i][1], moved[i][0]); } catch { }
                throw;
            }
            RemoveEmptyFolders(dir, false);
        }

        static void MoveFile(string from, string to, List<string[]> moved)
        {
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(to));
            Retry(delegate { File.Move(from, to); });
            moved.Add(new[] { from, to });
        }

        /// Remove empty folders under dir (and dir itself if asked), skipping any that cannot go.
        static void RemoveEmptyFolders(string dir, bool self)
        {
            foreach (string d in Directory.GetDirectories(dir)) RemoveEmptyFolders(d, true);
            if (self && Directory.GetFileSystemEntries(dir).Length == 0)
                try { Directory.Delete(dir); } catch { }
        }

        static void Retry(Action a)
        {
            for (int i = 0; ; i++)
            {
                try { a(); return; }
                catch (IOException) { if (i >= 9) throw new IOException("A file in the Mtrini Bots folder is in use. Close Mtrini Bots and try again."); }
                catch (UnauthorizedAccessException) { if (i >= 9) throw new IOException("Windows did not let the installer change the Mtrini Bots folder. Close Mtrini Bots and try again."); }
                Thread.Sleep(500);
            }
        }
    }

    /// A bot face, drawn the way the app draws it: one shape in the bot's colour and two capsule eyes on a 64x64 grid.
    class Face : Canvas
    {
        public readonly ScaleTransform Eyes = new ScaleTransform(1, 1, 0, 0);
        public readonly TranslateTransform Look = new TranslateTransform();
        public readonly TranslateTransform Hop = new TranslateTransform();

        public Face(string d, double ex, double ey, string color)
        {
            Width = 64; Height = 64;
            RenderTransform = Hop;
            Brush fill = (Brush)new BrushConverter().ConvertFromString(color);
            Children.Add(new System.Windows.Shapes.Path { Data = Geometry.Parse(d), Fill = fill, Stroke = fill, StrokeThickness = 5, StrokeLineJoin = PenLineJoin.Round });
            Canvas eyes = new Canvas { Width = 64, Height = 64 };
            Eyes.CenterX = ex + 4; Eyes.CenterY = ey;
            TransformGroup g = new TransformGroup();
            g.Children.Add(Eyes); g.Children.Add(Look);
            eyes.RenderTransform = g;
            foreach (double x in new[] { ex - 2.5, ex + 5.5 })
            {
                Rectangle r = new Rectangle { Width = 5, Height = 10, RadiusX = 2.5, RadiusY = 2.5, Fill = Brushes.White };
                SetLeft(r, x); SetTop(r, ey - 5);
                eyes.Children.Add(r);
            }
            Children.Add(eyes);
        }

        static string Star()
        {
            List<string> pts = new List<string>();
            for (int i = 0; i < 16; i++)
            {
                double r = i % 2 == 1 ? 22 : 28.5, a = i * Math.PI / 8 - Math.PI / 2;
                pts.Add(string.Format(System.Globalization.CultureInfo.InvariantCulture, "{0:0.0},{1:0.0}", 32 + r * Math.Cos(a), 32 + r * Math.Sin(a)));
            }
            return "M" + string.Join(" L", pts) + " Z";
        }

        // frontend/src/bots/mascots.ts, with the starter crew's colours
        public static Face[] Crew()
        {
            return new[] {
                new Face("M6 54 C6 40 10 30 18 30 C24 30 26 36 30 36 C34 36 36 18 46 18 C55 18 58 32 58 46 L58 54 Q58 58 54 58 L10 58 Q6 58 6 54 Z", 42, 30, "#5ad1e6"),
                new Face("M12 58 L12 34 C12 20 20 11 32 5 C44 11 52 20 52 34 L52 58 Z", 33, 28, "#f0892b"),
                new Face("M44 10 A26 26 0 1 0 56 46 A20 20 0 0 1 44 10 Z", 15, 31, "#26b97a"),
                new Face("M8 56 C8 28 26 8 56 8 C56 38 36 56 8 56 Z", 30, 29, "#8a5cf5"),
                new Face("M32 6 C45 6 50 17 50 30 C50 40 53 45 58 49 L58 52 L6 52 L6 49 C11 45 14 40 14 30 C14 17 19 6 32 6 Z M26 55 L38 55 C38 58 35 60 32 60 C29 60 26 58 26 55 Z", 31, 28, "#e5505b"),
                new Face(Star(), 31, 28, "#ec4899"),
            };
        }
    }

    class SetupWindow : Window
    {
        static readonly Brush Ink = Hex("#17191d"), Muted = Hex("#6b6b6b"), Paper = Hex("#fafafa"), Rule = Hex("#e6e3de"), Bad = Hex("#c2412d");
        readonly bool uninstall;
        readonly Face[] faces = Face.Crew();
        readonly List<Storyboard> idle = new List<Storyboard>();
        readonly TextBlock title = new TextBlock(), sub = new TextBlock(), status = new TextBlock(), foot = new TextBlock();
        readonly Button primary = new Button(), secondary = new Button(), optionsLink = new Button();
        readonly Border track = new Border(), fill = new Border();
        readonly StackPanel options = new StackPanel();
        readonly TextBox dirBox = new TextBox();
        readonly CheckBox desktopBox = new CheckBox();
        string dir;
        bool busy, finished;

        static Brush Hex(string h) { Brush b = (Brush)new BrushConverter().ConvertFromString(h); b.Freeze(); return b; }

        public SetupWindow(bool uninstall, string dir)
        {
            this.uninstall = uninstall;
            this.dir = dir;
            Title = uninstall ? "Remove Mtrini Bots" : "Install Mtrini Bots";
            Width = 560; SizeToContent = SizeToContent.Height;
            WindowStyle = WindowStyle.None; AllowsTransparency = true; Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize; WindowStartupLocation = WindowStartupLocation.CenterScreen;
            FontFamily = new FontFamily("Segoe UI Variable Display, Segoe UI");
            UseLayoutRounding = true;
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Display);
            try
            {
                System.Drawing.Icon ic = System.Drawing.Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location);
                Icon = System.Windows.Interop.Imaging.CreateBitmapSourceFromHIcon(ic.Handle, Int32Rect.Empty, System.Windows.Media.Imaging.BitmapSizeOptions.FromEmptyOptions());
            }
            catch { }

            Grid root = new Grid { Margin = new Thickness(18) };
            Border card = new Border
            {
                Background = Paper, BorderBrush = Rule, BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(18),
                Effect = new DropShadowEffect { BlurRadius = 28, ShadowDepth = 6, Opacity = 0.14, Direction = 270, Color = Color.FromRgb(40, 25, 10) },
            };
            root.Children.Add(card);
            card.MouseLeftButtonDown += delegate(object s, MouseButtonEventArgs e) { if (e.ButtonState == MouseButtonState.Pressed) DragMove(); };

            StackPanel body = new StackPanel { Margin = new Thickness(40, 18, 40, 26) };
            card.Child = body;

            Button close = Flat("✕", 14, Muted);
            close.HorizontalAlignment = HorizontalAlignment.Right;
            close.Margin = new Thickness(0, 0, -24, 0);
            close.ToolTip = "Close";
            close.Click += delegate { if (!busy) Close(); };
            body.Children.Add(close);

            StackPanel row = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 6, 0, 22) };
            foreach (Face f in faces)
            {
                Viewbox v = new Viewbox { Width = 50, Height = 50, Margin = new Thickness(9, 0, 9, 0), Child = f };
                row.Children.Add(v);
            }
            body.Children.Add(row);

            title.FontSize = 30; title.FontWeight = FontWeights.SemiBold; title.Foreground = Ink; title.HorizontalAlignment = HorizontalAlignment.Center;
            sub.FontSize = 15; sub.Foreground = Muted; sub.HorizontalAlignment = HorizontalAlignment.Center; sub.Margin = new Thickness(0, 4, 0, 26);
            sub.TextAlignment = TextAlignment.Center; sub.TextWrapping = TextWrapping.Wrap;
            body.Children.Add(title); body.Children.Add(sub);

            // progress: a thin track with a fill, hidden until work starts
            track.Height = 6; track.CornerRadius = new CornerRadius(3); track.Background = Rule; track.Width = 300; track.Visibility = Visibility.Collapsed;
            fill.HorizontalAlignment = HorizontalAlignment.Left; fill.CornerRadius = new CornerRadius(3); fill.Background = Ink; fill.Width = 0;
            track.Child = fill;
            body.Children.Add(track);
            status.FontSize = 13.5; status.Foreground = Muted; status.HorizontalAlignment = HorizontalAlignment.Center; status.Margin = new Thickness(0, 10, 0, 0);
            status.TextAlignment = TextAlignment.Center; status.TextWrapping = TextWrapping.Wrap; status.Visibility = Visibility.Collapsed;
            body.Children.Add(status);

            primary.Click += delegate { OnPrimary(); };
            body.Children.Add(Pill(primary, true));
            secondary.Click += delegate { OnSecondary(); };
            body.Children.Add(Pill(secondary, false));

            // options: where to install and a desktop shortcut, behind a small link
            optionsLink.Content = "Options";
            TextButton(optionsLink, 13, Muted);
            optionsLink.HorizontalAlignment = HorizontalAlignment.Center;
            optionsLink.Margin = new Thickness(0, 12, 0, 0);
            optionsLink.Click += delegate { options.Visibility = options.Visibility == Visibility.Visible ? Visibility.Collapsed : Visibility.Visible; };
            body.Children.Add(optionsLink);

            options.Visibility = Visibility.Collapsed; options.Margin = new Thickness(0, 12, 0, 0);
            DockPanel pick = new DockPanel();
            Button change = new Button { Content = "Change", Padding = new Thickness(12, 5, 12, 5), Margin = new Thickness(8, 0, 0, 0) };
            change.Click += delegate { Browse(); };
            DockPanel.SetDock(change, Dock.Right);
            pick.Children.Add(change);
            dirBox.Text = dir; dirBox.Padding = new Thickness(6, 5, 6, 5); dirBox.FontSize = 13; dirBox.VerticalContentAlignment = VerticalAlignment.Center;
            pick.Children.Add(dirBox);
            options.Children.Add(Caption("Install in"));
            options.Children.Add(pick);
            desktopBox.Content = "Add a desktop shortcut"; desktopBox.IsChecked = true; desktopBox.FontSize = 13; desktopBox.Foreground = Ink; desktopBox.Margin = new Thickness(0, 10, 0, 0);
            options.Children.Add(desktopBox);
            body.Children.Add(options);

            foot.FontSize = 12; foot.Foreground = Muted; foot.HorizontalAlignment = HorizontalAlignment.Center; foot.Margin = new Thickness(0, 18, 0, 0);
            body.Children.Add(foot);

            Content = root;
            if (uninstall) ShowUninstall(); else ShowStart();
            Loaded += delegate { StartIdle(); };
            Closing += delegate(object s, System.ComponentModel.CancelEventArgs e) { if (busy) e.Cancel = true; };
            KeyDown += delegate(object s, KeyEventArgs e) { if (e.Key == Key.Escape && !busy) Close(); };
        }

        // ---- screens

        void ShowStart()
        {
            bool update = Paths.Installed() != null;
            title.Text = "Mtrini Bots";
            sub.Text = "Bots that work for you, on your PC.";
            SetPrimary(update ? "Update" : "Install");
            secondary.Visibility = Visibility.Collapsed;
            optionsLink.Visibility = update ? Visibility.Collapsed : Visibility.Visible;
            double mb = 0;
            try { mb = Installer.PayloadSize() / 1e6; } catch { }
            foot.Text = string.Format("Version {0}{1} · Free and open source · No admin rights needed", BuildInfo.Version, mb > 0 ? string.Format(" · {0:0} MB", mb) : "");
        }

        void ShowUninstall()
        {
            title.Text = "Remove Mtrini Bots?";
            sub.Text = "Your bots, their memory and their files stay in " + Paths.DataDir + ". Delete that folder yourself if you want them gone too.";
            SetPrimary("Remove");
            secondary.Content = "Keep it"; secondary.Visibility = Visibility.Visible;
            optionsLink.Visibility = Visibility.Collapsed;
            foot.Text = "Version " + BuildInfo.Version;
            foreach (Face f in faces) Animate(f.Look, TranslateTransform.YProperty, 0, 2.5, 0.3);  // they look down
        }

        void ShowWorking()
        {
            busy = true;
            primary.Visibility = Visibility.Collapsed; secondary.Visibility = Visibility.Collapsed;
            optionsLink.Visibility = Visibility.Collapsed; options.Visibility = Visibility.Collapsed;
            track.Visibility = Visibility.Visible; status.Visibility = Visibility.Visible;
            status.Foreground = Muted;
            title.Text = uninstall ? "Removing Mtrini Bots" : "Setting up your bots";
            sub.Text = uninstall ? "This takes a few seconds." : "This takes under a minute.";
            Work(true);
        }

        void ShowDone()
        {
            busy = false; finished = true;
            Work(false);
            track.Visibility = Visibility.Collapsed;
            status.Visibility = Visibility.Collapsed;
            if (uninstall)
            {
                title.Text = "Mtrini Bots is removed";
                sub.Text = "Your bots and their files are still in " + Paths.DataDir + ".";
                SetPrimary("Close");
            }
            else
            {
                title.Text = "Your bots are ready";
                sub.Text = "Mtrini Bots is in your Start menu" + (desktopBox.IsChecked == true ? " and on your desktop." : ".");
                SetPrimary("Open Mtrini Bots");
                secondary.Content = "Close"; secondary.Visibility = Visibility.Visible;
                foreach (Face f in faces) Blink(f, 0.15);
            }
        }

        void ShowError(string message)
        {
            busy = false;
            Work(false);
            track.Visibility = Visibility.Collapsed;
            title.Text = uninstall ? "Mtrini Bots was not removed" : "Mtrini Bots was not installed";
            sub.Text = uninstall ? "Nothing else was changed." : "Your PC is as it was before.";
            status.Text = message; status.Foreground = Bad; status.Visibility = Visibility.Visible;
            SetPrimary("Try again");
            secondary.Content = "Close"; secondary.Visibility = Visibility.Visible;
        }

        // ---- actions

        void OnPrimary()
        {
            if (finished)
            {
                if (!uninstall) Launch(System.IO.Path.Combine(dir, Paths.ExeName));
                Close();
                return;
            }
            if (!uninstall)
            {
                string d = (dirBox.Text ?? "").Trim();
                if (d.Length == 0 || !System.IO.Path.IsPathRooted(d)) { ShowError("Choose a full folder path, like " + Paths.DefaultDir + "."); return; }
                dir = d;
            }
            ShowWorking();
            Installer job = new Installer { Dir = dir, Desktop = desktopBox.IsChecked == true };
            job.Progress = delegate(double p, string text) { Dispatcher.BeginInvoke(new Action(delegate { SetProgress(p, text); })); };
            Thread t = new Thread(delegate()
            {
                try
                {
                    if (uninstall) job.Uninstall(); else job.Install();
                    Dispatcher.BeginInvoke(new Action(ShowDone));
                }
                catch (Exception ex)
                {
                    string msg = ex is IOException || ex is InvalidOperationException ? ex.Message : "Something went wrong: " + ex.Message;
                    Dispatcher.BeginInvoke(new Action(delegate { ShowError(msg); }));
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        void OnSecondary() { if (!busy) Close(); }

        void Browse()
        {
            using (System.Windows.Forms.FolderBrowserDialog d = new System.Windows.Forms.FolderBrowserDialog())
            {
                d.Description = "Choose where to install Mtrini Bots";
                if (d.ShowDialog() == System.Windows.Forms.DialogResult.OK)
                    dirBox.Text = System.IO.Path.Combine(d.SelectedPath, "MtriniBots");
            }
        }

        public static void Launch(string exe)
        {
            try { Process.Start(new ProcessStartInfo(exe) { WorkingDirectory = System.IO.Path.GetDirectoryName(exe), UseShellExecute = true }); } catch { }
        }

        void SetProgress(double p, string text)
        {
            double w = Math.Max(0, Math.Min(1, p)) * track.Width;
            fill.BeginAnimation(WidthProperty, new DoubleAnimation(w, TimeSpan.FromMilliseconds(160)));
            status.Text = p >= 1 ? text : string.Format("{0}… {1:0}%", text, p * 100);
        }

        // ---- motion: idle faces blink and glance; working faces hop in a wave

        void StartIdle()
        {
            Random rnd = new Random(7);
            for (int i = 0; i < faces.Length; i++)
            {
                Face f = faces[i];
                f.Hop.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(14, 0, TimeSpan.FromMilliseconds(420))
                { BeginTime = TimeSpan.FromMilliseconds(60 * i), EasingFunction = new BackEase { Amplitude = 0.6, EasingMode = EasingMode.EaseOut } });
                Storyboard sb = new Storyboard { RepeatBehavior = RepeatBehavior.Forever, Duration = TimeSpan.FromSeconds(3.2 + i * 0.37) };
                DoubleAnimationUsingKeyFrames blink = new DoubleAnimationUsingKeyFrames();
                double at = 0.8 + rnd.NextDouble() * 1.8;
                blink.KeyFrames.Add(new DiscreteDoubleKeyFrame(1, KeyTime.FromTimeSpan(TimeSpan.Zero)));
                blink.KeyFrames.Add(new LinearDoubleKeyFrame(1, KeyTime.FromTimeSpan(TimeSpan.FromSeconds(at))));
                blink.KeyFrames.Add(new LinearDoubleKeyFrame(0.1, KeyTime.FromTimeSpan(TimeSpan.FromSeconds(at + 0.07))));
                blink.KeyFrames.Add(new LinearDoubleKeyFrame(1, KeyTime.FromTimeSpan(TimeSpan.FromSeconds(at + 0.14))));
                Storyboard.SetTarget(blink, f.Eyes); Storyboard.SetTargetProperty(blink, new PropertyPath(ScaleTransform.ScaleYProperty));
                sb.Children.Add(blink);
                if (!uninstall)
                {
                    DoubleAnimationUsingKeyFrames look = new DoubleAnimationUsingKeyFrames();
                    double lt = 1.2 + rnd.NextDouble();
                    double dx = rnd.Next(2) == 0 ? -2.5 : 2.5;
                    look.KeyFrames.Add(new DiscreteDoubleKeyFrame(0, KeyTime.FromTimeSpan(TimeSpan.Zero)));
                    look.KeyFrames.Add(new LinearDoubleKeyFrame(0, KeyTime.FromTimeSpan(TimeSpan.FromSeconds(lt))));
                    look.KeyFrames.Add(new SplineDoubleKeyFrame(dx, KeyTime.FromTimeSpan(TimeSpan.FromSeconds(lt + 0.18)), new KeySpline(0.4, 0, 0.2, 1)));
                    look.KeyFrames.Add(new LinearDoubleKeyFrame(dx, KeyTime.FromTimeSpan(TimeSpan.FromSeconds(lt + 0.9))));
                    look.KeyFrames.Add(new SplineDoubleKeyFrame(0, KeyTime.FromTimeSpan(TimeSpan.FromSeconds(lt + 1.08)), new KeySpline(0.4, 0, 0.2, 1)));
                    Storyboard.SetTarget(look, f.Look); Storyboard.SetTargetProperty(look, new PropertyPath(TranslateTransform.XProperty));
                    sb.Children.Add(look);
                }
                sb.Begin();
                idle.Add(sb);
            }
        }

        void Work(bool on)
        {
            for (int i = 0; i < faces.Length; i++)
            {
                Face f = faces[i];
                if (on)
                {
                    DoubleAnimation hop = new DoubleAnimation(0, -7, TimeSpan.FromMilliseconds(260))
                    { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever, BeginTime = TimeSpan.FromMilliseconds(90 * i), EasingFunction = new SineEase { EasingMode = EasingMode.EaseInOut } };
                    f.Hop.BeginAnimation(TranslateTransform.YProperty, hop);
                    DoubleAnimation squint = new DoubleAnimation(1, 0.55, TimeSpan.FromMilliseconds(260))
                    { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever, BeginTime = TimeSpan.FromMilliseconds(90 * i) };
                    f.Eyes.BeginAnimation(ScaleTransform.ScaleYProperty, squint);
                }
                else
                {
                    f.Hop.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(0, TimeSpan.FromMilliseconds(200)));
                    f.Eyes.BeginAnimation(ScaleTransform.ScaleYProperty, null);
                }
            }
            if (on) foreach (Storyboard sb in idle) sb.Pause(); else foreach (Storyboard sb in idle) sb.Resume();
        }

        static void Blink(Face f, double delay)
        {
            DoubleAnimationUsingKeyFrames b = new DoubleAnimationUsingKeyFrames { BeginTime = TimeSpan.FromSeconds(delay) };
            b.KeyFrames.Add(new LinearDoubleKeyFrame(0.1, KeyTime.FromTimeSpan(TimeSpan.FromSeconds(0.07))));
            b.KeyFrames.Add(new LinearDoubleKeyFrame(1, KeyTime.FromTimeSpan(TimeSpan.FromSeconds(0.14))));
            f.Eyes.BeginAnimation(ScaleTransform.ScaleYProperty, b);
        }

        static void Animate(Animatable target, DependencyProperty prop, double from, double to, double seconds)
        {
            target.BeginAnimation(prop, new DoubleAnimation(from, to, TimeSpan.FromSeconds(seconds)) { EasingFunction = new CubicEase { EasingMode = EasingMode.EaseInOut } });
        }

        // ---- small building blocks

        void SetPrimary(string text) { primary.Content = text; primary.Visibility = Visibility.Visible; }

        static TextBlock Caption(string text)
        {
            return new TextBlock { Text = text, FontSize = 12.5, Foreground = Muted, Margin = new Thickness(0, 0, 0, 6) };
        }

        static Button Flat(string text, double size, Brush color)
        {
            Button b = new Button { Content = text };
            TextButton(b, size, color);
            return b;
        }

        /// A text-only button: no chrome, a hand cursor, underline on hover.
        static void TextButton(Button b, double size, Brush color)
        {
            FrameworkElementFactory t = new FrameworkElementFactory(typeof(ContentPresenter));
            b.Template = new ControlTemplate(typeof(Button)) { VisualTree = t };
            b.FontSize = size; b.Foreground = color; b.Background = Brushes.Transparent; b.Cursor = Cursors.Hand;
            b.Padding = new Thickness(4);
            b.MouseEnter += delegate { b.Opacity = 0.7; };
            b.MouseLeave += delegate { b.Opacity = 1; };
        }

        /// A rounded pill: dark for the main action, outlined for the other one.
        static FrameworkElement Pill(Button b, bool main)
        {
            FrameworkElementFactory border = new FrameworkElementFactory(typeof(Border));
            border.SetValue(Border.CornerRadiusProperty, new CornerRadius(12));
            border.SetValue(Border.BackgroundProperty, main ? Ink : Brushes.Transparent);
            border.SetValue(Border.BorderBrushProperty, main ? Ink : Rule);
            border.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            border.Name = "box";
            FrameworkElementFactory cp = new FrameworkElementFactory(typeof(ContentPresenter));
            cp.SetValue(HorizontalAlignmentProperty, HorizontalAlignment.Center);
            cp.SetValue(VerticalAlignmentProperty, VerticalAlignment.Center);
            border.AppendChild(cp);
            ControlTemplate tpl = new ControlTemplate(typeof(Button)) { VisualTree = border };
            Trigger hover = new Trigger { Property = IsMouseOverProperty, Value = true };
            hover.Setters.Add(new Setter(OpacityProperty, 0.88));
            Trigger press = new Trigger { Property = Button.IsPressedProperty, Value = true };
            press.Setters.Add(new Setter(RenderTransformProperty, new ScaleTransform(0.97, 0.97)));
            tpl.Triggers.Add(hover); tpl.Triggers.Add(press);
            b.Template = tpl;
            b.RenderTransformOrigin = new Point(0.5, 0.5);
            b.Width = 220; b.Height = 46; b.FontSize = 15; b.FontWeight = FontWeights.SemiBold;
            b.Foreground = main ? Brushes.White : Ink;
            b.Cursor = Cursors.Hand; b.HorizontalAlignment = HorizontalAlignment.Center;
            b.Margin = new Thickness(0, main ? 6 : 10, 0, 0);
            b.FocusVisualStyle = null;
            if (main) b.IsDefault = true;
            return b;
        }
    }

    static class Program
    {
        [STAThread]
        static int Main(string[] args)
        {
            List<string> a = new List<string>(args);
            bool uninstall = a.Contains("--uninstall"), silent = a.Contains("--silent");
            int tr = a.IndexOf("--test-root");
            if (tr >= 0 && tr + 1 < a.Count) Paths.TestRoot = System.IO.Path.GetFullPath(a[tr + 1]);

            string installed = Paths.Installed();
            string dir = installed ?? Paths.DefaultDir;
            if (uninstall)
            {
                string here = System.IO.Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location).TrimEnd('\\');
                // The uninstaller lives in the folder it removes: run a copy from the temp folder instead.
                if (installed != null && string.Equals(here, installed, StringComparison.OrdinalIgnoreCase) && !a.Contains("--from-temp"))
                {
                    string copy = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "MtriniBots-uninstall-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".exe");
                    File.Copy(Assembly.GetExecutingAssembly().Location, copy, true);
                    // This exe keeps its own file open, so the copy waits for it to exit before removing the folder.
                    List<string> pass = new List<string>(args) { "--from-temp", "--parent", Process.GetCurrentProcess().Id.ToString() };
                    Process.Start(new ProcessStartInfo(copy, Quote(pass)) { UseShellExecute = false });
                    return 0;
                }
                int pp = a.IndexOf("--parent"), pid;
                if (pp >= 0 && pp + 1 < a.Count && int.TryParse(a[pp + 1], out pid))
                {
                    try { Process.GetProcessById(pid).WaitForExit(15000); } catch { }  // already gone
                }
                if (installed == null) { if (!silent) MessageBox.Show("Mtrini Bots is not installed.", "Mtrini Bots"); return 0; }
            }

            int code = 0;
            if (silent)
            {
                try
                {
                    Installer job = new Installer { Dir = dir };
                    if (uninstall) job.Uninstall(); else job.Install();
                }
                catch (Exception ex)
                {
                    // No window to show it in: the reason goes to %TEMP%\MtriniBots-setup.log.
                    try { File.AppendAllText(System.IO.Path.Combine(System.IO.Path.GetTempPath(), "MtriniBots-setup.log"), DateTime.Now.ToString("s") + " " + ex + Environment.NewLine); } catch { }
                    code = 1;
                }
            }
            else
            {
                Application app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
                app.Run(new SetupWindow(uninstall, dir));
            }
            if (a.Contains("--from-temp")) DeleteSelfLater();
            return code;
        }

        static string Quote(List<string> args)
        {
            List<string> q = new List<string>();
            foreach (string s in args) q.Add(s.Contains(" ") ? "\"" + s + "\"" : s);
            return string.Join(" ", q);
        }

        /// The temp copy of the uninstaller removes itself a moment after it exits.
        static void DeleteSelfLater()
        {
            string me = Assembly.GetExecutingAssembly().Location;
            try
            {
                Process.Start(new ProcessStartInfo("cmd.exe", "/c ping -n 3 127.0.0.1 >nul & del /f /q \"" + me + "\"")
                { CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden, UseShellExecute = false });
            }
            catch { }
        }
    }
}
