# Archive test fixtures

- `models.7z`: made for Printventory's archive tests.
- `libarchive-rar4.rar`: RAR4 archive, decoded from `libarchive/test/test_read_format_rar.rar.uu`
  in the libarchive project (https://github.com/libarchive/libarchive). Contains `test.txt`,
  `testlink`, `testdir/test.txt` and the empty folder `testemptydir/`.
- `libarchive-rar5-stored.rar`: RAR5 archive (stored, no compression), decoded from
  `libarchive/test/test_read_format_rar5_stored.rar.uu`. Contains `helloworld.txt`.

The libarchive files are under libarchive's BSD 2-clause license.
