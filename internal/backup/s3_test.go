package backup

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"mensaplan/internal/backup/backuptest"
)

// The signatures are those that Amazon's own library (botocore 1.45) makes for the same requests.
func TestSign(t *testing.T) {
	b, err := NewBucket("https://abc.eu.r2.cloudflarestorage.com/plan-backup/", "AKIDEXAMPLE", "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY")
	if err != nil {
		t.Fatal(err)
	}
	b.now = func() time.Time { return time.Date(2027, 1, 2, 3, 4, 5, 0, time.UTC) }
	list := "?" + strings.ReplaceAll(url.Values{"list-type": {"2"}, "prefix": {"mensaplan-"}, "continuation-token": {"a+b/== c"}}.Encode(), "+", "%20")
	for _, c := range []struct{ method, path, body, want string }{
		{"PUT", "/mensaplan-20270102T030405Z.backup", "hello", "539a70f4e039e1bbbdbafcfc0a800687123b71e1cbfc5c34fcdfc43bf3424263"},
		{"GET", list, "", "d77c765042a023a5e4c426dc48f1f41c27838a5aa70705f7327188f4b04ccc5f"},
		{"DELETE", "/mensaplan-20270102T030405Z.backup", "", "e9bb514334430a15f3b631701a9e380f8095859e72a6ea6855ddfd42e4c7f029"},
	} {
		r, err := http.NewRequest(c.method, b.url.String()+c.path, nil)
		if err != nil {
			t.Fatal(err)
		}
		b.sign(r, []byte(c.body))
		if got := r.Header.Get("Authorization"); !strings.HasSuffix(got, "Signature="+c.want) {
			t.Errorf("%s: %s", c.method, got)
		}
	}
}

func TestBucket(t *testing.T) {
	server := backuptest.New()
	defer server.Close()
	server.PerPage = 2
	b, err := NewBucket(server.Bucket(), "id", "secret")
	if err != nil {
		t.Fatal(err)
	}
	for i := range 5 {
		if err := b.Put(t.Context(), fmt.Sprintf("mensaplan-%d", i), []byte("hello")); err != nil {
			t.Fatal(err)
		}
	}
	server.Put("other", nil)
	if files, err := b.List(t.Context(), prefix); len(files) != 5 || err != nil || files[4] != (object{"mensaplan-4", 5}) {
		t.Errorf("listed %v, %v", files, err)
	}
	if data, err := b.Get(t.Context(), "mensaplan-1"); string(data) != "hello" || err != nil {
		t.Errorf("got %q, %v", data, err)
	}
	if err := b.Delete(t.Context(), "mensaplan-1"); err != nil {
		t.Error(err)
	}
	if _, err := b.Get(t.Context(), "mensaplan-1"); err == nil || !strings.Contains(err.Error(), "404 Not Found NoSuchKey") {
		t.Errorf("a deleted file: %v", err)
	}
	server.Break(true)
	if err := b.Put(t.Context(), "x", nil); err == nil || !strings.Contains(err.Error(), "AccessDenied") {
		t.Errorf("refused: %v", err)
	}
	for _, address := range []string{"", "x", "http://example.com/b", "https://example.com", "https://example.com/", "https://example.com/a/b", "https://u:p@example.com/b", "https://example.com/b?x=1"} {
		if _, err := NewBucket(address, "id", "secret"); err == nil {
			t.Errorf("address %q taken", address)
		}
	}
	if _, err := NewBucket("https://example.com/b", "id", ""); err == nil {
		t.Error("no secret needed")
	}
}
