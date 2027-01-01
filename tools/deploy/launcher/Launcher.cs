// ZenkaiTV-Deploy.exe: finds the repo and Node.js, then starts tools/deploy/server.mjs
// without a console window. Build instructions: tools/deploy/README.md
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("ZenkaiTV Deploy")]
[assembly: AssemblyProduct("ZenkaiTV Deploy")]
[assembly: AssemblyCompany("JSolanoDev")]
[assembly: AssemblyVersion("1.0.0.0")]

static class Launcher
{
    const string Script = "tools/deploy/server.mjs";

    [STAThread]
    static int Main()
    {
        Application.EnableVisualStyles();
        string root = FindRoot(AppDomain.CurrentDomain.BaseDirectory);
        if (root == null)
            return Fail("No encuentro el proyecto.\n\nDeja ZenkaiTV-Deploy.exe dentro de la carpeta de ZenkaiTV. Para tenerlo en el escritorio, crea un acceso directo.");

        string node = FindNode();
        if (node == null)
            return Fail("Falta Node.js 20 o superior.\n\nInstálalo desde https://nodejs.org y vuelve a abrir esta herramienta.");

        string log = Path.Combine(Path.GetTempPath(), "zenkaitv-deploy.log");
        try { File.Delete(log); } catch (IOException) { } catch (UnauthorizedAccessException) { }

        string script = Path.Combine(root, Script.Replace('/', Path.DirectorySeparatorChar));
        using (Process server = Start(node, "\"" + script + "\"", root))
        {
            // The server keeps running on its own; only an early exit is a failure.
            if (server.WaitForExit(8000) && server.ExitCode != 0)
                return Fail("No se pudo abrir ZenkaiTV Deploy.\n\n" + (File.Exists(log) ? File.ReadAllText(log) : "Código " + server.ExitCode));
        }
        return 0;
    }

    static string FindRoot(string start)
    {
        for (DirectoryInfo dir = new DirectoryInfo(start); dir != null; dir = dir.Parent)
            if (File.Exists(Path.Combine(dir.FullName, Script.Replace('/', Path.DirectorySeparatorChar)))) return dir.FullName;
        return null;
    }

    static string FindNode()
    {
        string programs = Environment.GetEnvironmentVariable("ProgramW6432") ?? Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        foreach (string candidate in new[] { "node", Path.Combine(programs, "nodejs", "node.exe") })
        {
            try
            {
                ProcessStartInfo info = Info(candidate, "--version", null);
                info.RedirectStandardOutput = true;
                using (Process process = Process.Start(info))
                {
                    string version = process.StandardOutput.ReadToEnd().Trim().TrimStart('v');
                    process.WaitForExit();
                    int major;
                    if (int.TryParse(version.Split('.')[0], out major) && major >= 20) return candidate;
                }
            }
            catch (System.ComponentModel.Win32Exception) { } // not installed here; try the next one
        }
        return null;
    }

    static ProcessStartInfo Info(string file, string arguments, string directory)
    {
        ProcessStartInfo info = new ProcessStartInfo(file, arguments);
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        if (directory != null) info.WorkingDirectory = directory;
        return info;
    }

    static Process Start(string file, string arguments, string directory)
    {
        return Process.Start(Info(file, arguments, directory));
    }

    static int Fail(string message)
    {
        MessageBox.Show(message, "ZenkaiTV Deploy", MessageBoxButtons.OK, MessageBoxIcon.Error);
        return 1;
    }
}
