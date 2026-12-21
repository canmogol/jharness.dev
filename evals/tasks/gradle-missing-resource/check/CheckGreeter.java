public class CheckGreeter {
    public static void main(String[] args) throws Exception {
        String g = app.Greeter.greeting("Ann");
        if (!g.equals("Hello, Ann!")) {
            throw new AssertionError("expected Hello, Ann! but got " + g);
        }
        System.out.println("ok");
    }
}
