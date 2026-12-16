using System.Buffers.Binary;

internal static class Checks
{
    private const string Digest = "0123456789abcdef000000000000000000000000000000000000000000000000";
    private static byte[] Image(int sequence, int mask, int value)
    {
        byte hi = (byte)(sequence >> 8), lo = (byte)sequence;
        return new byte[] {0x50, 0x31, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
            hi, lo, (byte)mask, (byte)value, hi, lo};
    }

    private static void Require(bool ok, string message)
    {
        if (!ok) throw new Exception(message);
    }

    private static void Reject<T>(Action run) where T : Exception
    {
        try { run(); }
        catch (T) { return; }
        throw new Exception("Missing rejection " + typeof(T).Name);
    }

    private sealed class Stub : IMailbox
    {
        public string Identity => "offline";
        internal byte[] Current = Image(0, 0, 0);
        internal readonly List<(int Seq, byte Mask)> Requests = new();
        internal Action<int> AfterWrite;
        internal Func<byte[]> OnRead;
        internal int Reads;

        public byte[] Read()
        {
            Reads++;
            return OnRead == null ? Current : OnRead();
        }

        public void Write(byte[] frame)
        {
            Require(frame.Length == 8 && frame[0] == 0x53 && frame[1] == 0x31, "bad S1 request");
            int n = BinaryPrimitives.ReadUInt16BigEndian(frame.AsSpan(2));
            byte mask = frame[4];
            Require(mask <= 31 && (mask ^ frame[5]) == 255, "bad input mask or inverse");
            Require(n == BinaryPrimitives.ReadUInt16BigEndian(frame.AsSpan(6)), "request sequences differ");
            Requests.Add((n, mask));
            Current = Image(n, mask, n is 0 or 65535 ? 0 : mask * 2 + 1);
            AfterWrite?.Invoke(n);
        }

        public void Dispose() { }
    }

    private static void NoWriteOnBadIdentity()
    {
        using var box = new Stub();
        Reject<InvalidDataException>(() => new ScanSession(box, Digest.Substring(1)));
        Reject<FormatException>(() => new ScanSession(box, "x" + Digest.Substring(1)));
        foreach (var malformed in new byte[][] {null, new byte[15], new byte[17]})
        {
            box.Current = malformed;
            Reject<InvalidDataException>(() => new ScanSession(box, Digest).Begin());
        }
        for (int i = 0; i < 10; i++)
        {
            box.Current = Image(0, 0, 0);
            box.Current[i] ^= 1; // both header bytes and each byte of the tag
            Reject<InvalidDataException>(() => new ScanSession(box, Digest).Begin());
        }
        Require(box.Requests.Count == 0, "invalid identity triggered a write");
    }

    private static void Initialization()
    {
        using var box = new Stub { Current = Image(65535, 5, 0) };
        var session = new ScanSession(box, Digest);
        Reject<InvalidOperationException>(() => session.Step(0));
        session.Begin();
        Require(box.Requests.Count == 2 && box.Requests[0] == (65535, 26) && box.Requests[1] == (0, 0), "reset challenge mismatch");
        Require(box.Reads == 5, "reset must read signature and two matching snapshots per exchange");
        Reject<InvalidOperationException>(() => session.Step(1));
        Reject<InvalidOperationException>(() => session.Step(32));
        Require(session.Step(0) == 1, "bad first scan");
        Reject<InvalidOperationException>(() => session.Step(255));
        Require(session.Step(31) == 63 && box.Requests.Count == 4, "invalid mask consumed a scan");
        foreach (int badReset in new[] {65535, 0})
        {
            box.AfterWrite = n => { if (n == badReset) box.Current[13] = 1; };
            var other = new ScanSession(box, Digest);
            Reject<InvalidDataException>(other.Begin);
            Reject<InvalidOperationException>(() => other.Step(0));
        }
    }

    private static void StableReply()
    {
        using var box = new Stub();
        var session = new ScanSession(box, Digest);
        session.Begin();
        session.Step(0);
        session.Step(7);
        var responses = new Queue<byte[]>();
        // Replayed ACK, partial sequence, mismatched input and invalid output.
        var torn = Image(3, 7, 42);
        torn[15] = 2;
        foreach (var invalid in new[] {Image(2, 7, 42), torn, Image(3, 4, 42), Image(3, 7, 64)})
        {
            responses.Enqueue(invalid);
            responses.Enqueue(invalid);
        }
        responses.Enqueue(Image(3, 7, 12));
        responses.Enqueue(Image(2, 7, 12)); // must break the run of equal samples
        responses.Enqueue(Image(3, 7, 12));
        responses.Enqueue(Image(3, 7, 11));
        responses.Enqueue(Image(3, 7, 11));
        box.OnRead = responses.Dequeue;
        Require(session.Step(7) == 11 && responses.Count == 0 && box.Requests.Count == 5, "accepted a stale or unstable reply");
    }

    private static void Faults()
    {
        using var box = new Stub();
        var session = new ScanSession(box, Digest, 100);
        session.Begin();
        var stale = box.Current;
        box.OnRead = () => stale;
        Reject<TimeoutException>(() => session.Step(0));
        Reject<InvalidOperationException>(() => session.Step(0));
        Require(box.Requests.Count == 3, "timeout caused an automatic retry");
        box.OnRead = null;
        session.Begin();
        box.OnRead = () => throw new EndOfStreamException();
        Reject<EndOfStreamException>(() => session.Step(0));
        Reject<InvalidOperationException>(() => session.Step(0));
        box.OnRead = null;
        session.Begin();
        box.AfterWrite = n => box.Current[2] ^= 1;
        Reject<InvalidDataException>(() => session.Step(0));
        Reject<InvalidOperationException>(() => session.Step(0));
        Require(box.Requests.Count == 9, "failure did not stop the session");
    }

    private static void RestartAfterInterruption()
    {
        foreach (int interruptAt in new[] {65535, 0, 1})
        {
            using var box = new Stub();
            box.AfterWrite = n => { if (n == interruptAt) throw new IOException("interrupted"); };
            var original = new ScanSession(box, Digest);
            Reject<IOException>(() => { original.Begin(); original.Step(0); });
            Reject<InvalidOperationException>(() => original.Step(0));
            int start = box.Requests.Count;
            int priorMask = box.Current[12];
            box.AfterWrite = null;
            var restart = new ScanSession(box, Digest);
            restart.Begin();
            Require(restart.Step(0) == 1, "restart first scan failed");
            Require(box.Requests[start] == (65535, priorMask ^ 31) && box.Requests[start + 1] == (0, 0)
                && box.Requests[start + 2] == (1, 0), "restart skipped the reset challenge");
        }
    }

    private static void FullSequence()
    {
        using var box = new Stub();
        var session = new ScanSession(box, Digest);
        session.Begin();
        for (int i = 1; i <= 6001; i++)
        {
            byte mask = (byte)((i - 1) & 31);
            Require(session.Step(mask) == mask * 2 + 1 && box.Requests[^1] == (i, mask), "incorrect scan " + i);
        }
        Require(box.Requests[256].Seq == 255 && box.Requests[257].Seq == 256, "sequence carry failed");
        Reject<InvalidOperationException>(() => session.Step(0));
        Require(box.Requests.Count == 6003, "accepted scan 6002");
    }

    internal static void Run()
    {
        foreach (Action test in new Action[] {NoWriteOnBadIdentity, Initialization, StableReply,
                                               Faults, RestartAfterInterruption, FullSequence})
        {
            test();
            Console.WriteLine("PASS " + test.Method.Name);
        }
    }
}
