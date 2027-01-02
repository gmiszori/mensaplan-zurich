package backup

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

// Bucket is a bucket of a storage service that speaks Amazon's S3 protocol, such as Cloudflare R2.
type Bucket struct {
	url           *url.URL // of the bucket: https://<service>/<bucket>
	keyID, secret string
	http          *http.Client
	now           func() time.Time
}

// NewBucket returns the bucket at address, "https://<service>/<bucket>".
func NewBucket(address, keyID, secret string) (*Bucket, error) {
	u, err := url.Parse(strings.TrimSuffix(address, "/"))
	if err != nil {
		return nil, errors.New("the bucket's address can't be read")
	}
	local := u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1") // tests
	if u.Scheme != "https" && !local || u.Host == "" || strings.Count(u.Path, "/") != 1 || len(u.Path) < 2 || u.RawQuery != "" || u.User != nil {
		return nil, errors.New("the bucket's address must be https://<service>/<bucket>")
	}
	if keyID == "" || secret == "" {
		return nil, errors.New("the bucket's key is missing")
	}
	return &Bucket{url: u, keyID: keyID, secret: secret, now: time.Now, http: &http.Client{
		Timeout: 5 * time.Minute,
		// A signed request is for this address only.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

// region is part of every signature. R2 has only this one.
const region = "auto"

// object is a file in the bucket.
type object struct {
	Key  string `xml:"Key"`
	Size int64  `xml:"Size"`
}

// errRefused is the error of a request that the storage understood and won't do.
var errRefused = errors.New("refused")

// maxObject is the largest file read from the bucket.
const maxObject = 1 << 30

// Put saves a file.
func (b *Bucket) Put(ctx context.Context, key string, data []byte) error {
	_, err := b.do(ctx, http.MethodPut, key, nil, data)
	return err
}

// Get reads a file.
func (b *Bucket) Get(ctx context.Context, key string) ([]byte, error) {
	return b.do(ctx, http.MethodGet, key, nil, nil)
}

// Delete deletes a file.
func (b *Bucket) Delete(ctx context.Context, key string) error {
	_, err := b.do(ctx, http.MethodDelete, key, nil, nil)
	return err
}

// List lists the files whose names start with prefix.
func (b *Bucket) List(ctx context.Context, prefix string) ([]object, error) {
	var all []object
	query := url.Values{"list-type": {"2"}, "prefix": {prefix}}
	for range 100 { // pages of 1000
		raw, err := b.do(ctx, http.MethodGet, "", query, nil)
		if err != nil {
			return nil, err
		}
		var page struct {
			Contents  []object `xml:"Contents"`
			Truncated bool     `xml:"IsTruncated"`
			Next      string   `xml:"NextContinuationToken"`
		}
		if err := xml.Unmarshal(raw, &page); err != nil {
			return nil, fmt.Errorf("the list of files can't be read: %w", err)
		}
		all = append(all, page.Contents...)
		if !page.Truncated || page.Next == "" {
			break
		}
		query.Set("continuation-token", page.Next)
	}
	return all, nil
}

// do sends one signed request and returns the answer's body.
func (b *Bucket) do(ctx context.Context, method, key string, query url.Values, body []byte) ([]byte, error) {
	u := *b.url
	if key != "" {
		u.Path += "/" + key
	}
	u.RawQuery = strings.ReplaceAll(query.Encode(), "+", "%20") // sorted, as the signature wants it
	r, err := http.NewRequestWithContext(ctx, method, u.String(), bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	b.sign(r, body)
	resp, err := b.http.Do(r)
	if err != nil {
		if failed, ok := errors.AsType[*url.Error](err); ok {
			err = failed.Err // without the address, which is long
		}
		return nil, fmt.Errorf("the storage can't be reached: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxObject+1))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode/100 != 2 {
		var failed struct {
			Code string `xml:"Code"`
		}
		_ = xml.Unmarshal(raw, &failed)
		err := fmt.Errorf("the storage answered %s", strings.TrimSpace(resp.Status+" "+failed.Code))
		if resp.StatusCode/100 == 4 && resp.StatusCode != http.StatusTooManyRequests && resp.StatusCode != http.StatusRequestTimeout {
			err = fmt.Errorf("%w: %w", errRefused, err)
		}
		return nil, err
	}
	if len(raw) > maxObject {
		return nil, errors.New("the file is too large")
	}
	return raw, nil
}

// sign adds the headers of AWS Signature Version 4. Every file name used here is made of letters,
// digits, "-" and ".", so paths need no escaping.
func (b *Bucket) sign(r *http.Request, body []byte) {
	at := b.now().UTC()
	stamp, day := at.Format("20060102T150405Z"), at.Format("20060102")
	payload := hexSum(body)
	headers := map[string]string{"host": r.URL.Host, "x-amz-content-sha256": payload, "x-amz-date": stamp}
	r.Header.Set("X-Amz-Date", stamp)
	r.Header.Set("X-Amz-Content-Sha256", payload)

	names := []string{"host", "x-amz-content-sha256", "x-amz-date"}
	slices.Sort(names)
	canonical := r.Method + "\n" + r.URL.EscapedPath() + "\n" + r.URL.RawQuery + "\n"
	for _, name := range names {
		canonical += name + ":" + headers[name] + "\n"
	}
	signed := strings.Join(names, ";")
	canonical += "\n" + signed + "\n" + payload

	scope := day + "/" + region + "/s3/aws4_request"
	toSign := "AWS4-HMAC-SHA256\n" + stamp + "\n" + scope + "\n" + hexSum([]byte(canonical))
	key := []byte("AWS4" + b.secret)
	for _, part := range []string{day, region, "s3", "aws4_request"} {
		key = mac(key, part)
	}
	r.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential="+b.keyID+"/"+scope+", SignedHeaders="+signed+", Signature="+hex.EncodeToString(mac(key, toSign)))
}

func mac(key []byte, text string) []byte {
	h := hmac.New(sha256.New, key)
	h.Write([]byte(text))
	return h.Sum(nil)
}

func hexSum(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}
