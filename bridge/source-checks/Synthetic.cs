// A small, independent test double for the documented V20 surface. Neither the
// test-only constructor nor these types are compiled into the Windows worker.
using Siemens.Engineering;
using Siemens.Engineering.Compiler;
using Siemens.Engineering.HW.Features;
using Siemens.Engineering.SW;
using Siemens.Engineering.SW.ExternalSources;

internal sealed partial class Tia
{
    internal static Tia Synthetic() => new Tia { api = typeof(TiaPortal).Assembly };
}

namespace Siemens.Engineering
{
    public enum TiaPortalMode { WithoutUserInterface }
    public enum ProjectOpenMode { Primary, Secondary }
    public enum ExportOptions { None, WithDefaults }
    public interface IEngineeringServiceProvider { T GetService<T>() where T : class; }

    public sealed class TiaPortal : IDisposable
    {
        public static Project Fixture;
        public static List<string> Calls = new();
        public TiaPortal(TiaPortalMode mode) => Calls.Add(mode.ToString());
        public TiaPortal Projects => this;
        public Project Open(FileInfo file) => Open(file, null, ProjectOpenMode.Primary);
        public Project Retrieve(FileInfo file, DirectoryInfo dest) =>
            Retrieve(file, dest, null, ProjectOpenMode.Primary);
        public Project Open(FileInfo file, object credentials, ProjectOpenMode mode)
        {
            if (file.Extension != ".ap20" || !file.Exists || credentials != null) throw new Exception();
            Calls.Add("Open " + mode);
            return Fixture;
        }
        public Project Retrieve(FileInfo file, DirectoryInfo dest, object credentials, ProjectOpenMode mode)
        {
            if (file.Extension != ".zap20" || !file.Exists || !dest.Exists || credentials != null) throw new Exception();
            Calls.Add("Retrieve " + mode);
            return Fixture;
        }
        public void Dispose() => Calls.Add("Dispose");
    }

    public sealed class Device : IEngineeringServiceProvider
    {
        public List<Device> DeviceItems = new();
        public object Software;
        public T GetService<T>() where T : class =>
            Software == null ? null : new SoftwareContainer { Software = Software } as T;
    }

    public class DeviceGroup
    {
        public List<Device> Devices = new();
        public List<DeviceGroup> Groups = new();
        public void Add(object plc) =>
            Devices.Add(new Device { DeviceItems = { new Device { DeviceItems = { new Device { Software = plc } } } } });
    }

    public sealed class Project : DeviceGroup
    {
        public string Name = "SyntheticProject";
        public bool IsPrimary;
        public DeviceGroup UngroupedDevicesGroup = new();
        public List<DeviceGroup> DeviceGroups = new();
        public void Close() => TiaPortal.Calls.Add("Close");
        public void Save() => throw new Exception("Unexpected Save");
    }
}

namespace Siemens.Engineering.Compiler
{
    public interface ICompilable { CompilerResult Compile(); }
    public sealed class CompilerResult
    {
        public string State = "Success";
        public int ErrorCount = 0, WarningCount = 0;
        public object[] Messages = Array.Empty<object>();
    }
}

namespace Siemens.Engineering.HW.Features
{
    public sealed class SoftwareContainer { public object Software; }
}

namespace Siemens.Engineering.SW
{
    public sealed class PlcSoftware : IEngineeringServiceProvider, ICompilable
    {
        public string Name;
        public Group BlockGroup = new("Program blocks");
        public PlcExternalSourceSystemGroup ExternalSourceGroup = new();
        public PlcSoftware(string name) => Name = name;
        public T GetService<T>() where T : class => this as T;
        public CompilerResult Compile()
        {
            TiaPortal.Calls.Add("Compile " + Name);
            return new CompilerResult();
        }
    }

    public sealed class Group
    {
        public string Name;
        public List<Group> Groups = new();
        public List<object> Blocks = new();
        public Group(string name) => Name = name;
        public Group Add(string name)
        {
            var group = new Group(name);
            Groups.Add(group);
            return group;
        }
    }

    public enum ProgrammingLanguage { SCL, LAD, GRAPH, STL, DB }

    public class Block
    {
        public string Name;
        public ProgrammingLanguage ProgrammingLanguage;
        public bool? Locked = false;
        public bool IsKnowHowProtected => Locked ?? throw new InvalidOperationException("Missing protection state");
        public Block(string name) => Name = name;
        public void Export(FileInfo path, ExportOptions options)
        {
            if (IsKnowHowProtected || path.Extension != ".xml" || path.Exists ||
                options != ExportOptions.WithDefaults ||
                (ProgrammingLanguage != ProgrammingLanguage.LAD && ProgrammingLanguage != ProgrammingLanguage.GRAPH))
                throw new InvalidOperationException();
            TiaPortal.Calls.Add("Export " + options + " " + Name);
            File.WriteAllText(path.FullName, "<Document>" + Name + "</Document>");
        }
    }

    public sealed class SourceBlock : Block, IGenerateSource
    {
        public byte[] Source;
        public SourceBlock(string name, string source = "") : base(name) =>
            Source = System.Text.Encoding.UTF8.GetBytes(source);
    }
}

namespace Siemens.Engineering.SW.ExternalSources
{
    public interface IGenerateSource { }
    public enum GenerateOptions { WithDependencies, None }

    public sealed class PlcExternalSourceSystemGroup
    {
        public bool Denied;
        public void GenerateSource(IEnumerable<IGenerateSource> blocks, FileInfo path, GenerateOptions options)
        {
            var block = (SourceBlock)blocks.Single();
            TiaPortal.Calls.Add("Generate " + options + " " + block.Name);
            if (Denied) throw new InvalidOperationException("Private SDK diagnostics");
            if (path.Extension != ".scl" || path.Exists || block.IsKnowHowProtected ||
                block.ProgrammingLanguage != ProgrammingLanguage.SCL || options != GenerateOptions.None)
                throw new InvalidOperationException();
            File.WriteAllBytes(path.FullName, block.Source);
        }
    }
}
